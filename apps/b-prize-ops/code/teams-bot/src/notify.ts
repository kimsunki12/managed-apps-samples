import crypto from 'node:crypto';
import type { App } from '@microsoft/teams.apps';
import { assigneeEmailsOf, getDeptMembers, getEvent, getSites, missingFor, type DeptMember } from './graph.js';
import { DEPTS, HUMAN, isDept, type EventData } from './model.js';
import { buildEventCard, doneCard, type CardData } from './eventCard.js';
import { conversations, getEventState, setEventState, updateConversation, type ConvRef } from './store.js';

export const asMessage = (card: unknown) => ({
  type: 'message' as const,
  attachments: [{ contentType: 'application/vnd.microsoft.card.adaptive', content: card }],
});

export async function loadCardData(e: EventData): Promise<CardData> {
  const needSites = e.status === '배분안검수' || e.status === '업무가이드검수';
  const [allocMissing, cosMissing, sites] = await Promise.all([
    missingFor(e, 'alloc'),
    missingFor(e, 'cos'),
    needSites ? getSites(e.id) : Promise.resolve([]),
  ]);
  return { event: e, sites, allocMissing, cosMissing };
}

// Teams cards that were sent for an earlier status can no longer be acted on. `except` is the chat that is answered in place
export async function retireCards(app: App, e: EventData, except?: string) {
  const state = getEventState(e.id);
  const retired = Object.entries(state.cards ?? {}).filter(([convId, c]) => c.status !== e.status && convId !== except);
  if (!retired.length) return;
  const card = doneCard(e, '다른 곳에서 처리됐어요');
  for (const [convId, c] of retired) {
    try {
      await app.api.conversations.activities(convId).update(c.activityId, asMessage(card));
    } catch (err) {
      console.warn(`retire card failed (${e.id}, ${convId}): ${(err as Error).message}`);
    }
  }
  const cards = { ...(state.cards ?? {}) };
  for (const [convId] of retired) delete cards[convId];
  setEventState(e.id, { cards });
}

export type NotifyResult = { ok: boolean; result: string; sent?: number; to?: string };

const chains = new Map<number, Promise<unknown>>();
// the SharePoint trigger can fire several times for one change, so calls for the same event run one after another
export function serial<T>(id: number, fn: () => Promise<T>): Promise<T> {
  const next = (chains.get(id) ?? Promise.resolve()).catch(() => undefined).then(fn);
  chains.set(id, next);
  return next;
}

const low = (s: string | undefined) => (s ?? '').trim().toLowerCase();

// who is in this chat: saved from the activity, otherwise asked once from Teams (no Graph permission needed) and saved
export async function identify(app: App, c: ConvRef): Promise<{ emails: string[]; objectId: string }> {
  let { aadObjectId, email, upn } = c;
  if ((!aadObjectId || (!email && !upn)) && c.userId) {
    try {
      const m = await app.api.conversations.getMemberById(c.id, c.userId);
      aadObjectId = low(aadObjectId || m.aadObjectId) || undefined;
      email = low(email || m.email) || undefined;
      upn = low(upn || m.userPrincipalName) || undefined;
      updateConversation(c.id, { aadObjectId, email, upn });
    } catch (err) {
      console.warn(`member lookup failed (${c.id}): ${(err as Error).message}`);
    }
  }
  return { emails: [...new Set([low(email), low(upn)].filter(Boolean))], objectId: low(aadObjectId) };
}

type Target = { why: string; emails: Set<string>; objectIds: Set<string> };

const targetOf = (why: string, emails: string[], members: DeptMember[]): Target => {
  const set = new Set(emails.filter(Boolean));
  const ids = members.filter((m) => m.objectId && set.has(m.email)).map((m) => m.objectId);
  return { why, emails: set, objectIds: new Set(ids) };
};

// 설계안 6.4: the event's assignees (Assignee + Assignees); without assignees, the active members of its department.
// A '미지정' event (or one without a department) goes to both departments. Shared-mailbox rows never get cards.
// When none of the assignees has a chat with the bot yet, the department is used so the card is not lost (가정).
export async function recipientsFor(e: EventData): Promise<Target[]> {
  const out: Target[] = [];
  const assignees = await assigneeEmailsOf(e);
  let members: DeptMember[] | null = null;
  try {
    members = await getDeptMembers();
  } catch (err) {
    console.warn(`DeptMembers read failed: ${(err as Error).message}`);
  }
  if (assignees.length) out.push(targetOf('담당자', assignees, members ?? []));
  else if (e.assigneeIds.length) console.warn(`notify: event ${e.id} assignee e-mail not found -> department members`);
  if (!members) {
    if (!out.length) throw new Error('DeptMembers 를 읽지 못해 알림 받을 부서 구성원을 정할 수 없습니다');
    return out;
  }
  const depts: string[] = isDept(e.department) ? [e.department] : [...DEPTS];
  const rows = members.filter((m) => m.active && m.type !== '공용메일함' && m.departments.some((d) => depts.includes(d)));
  out.push({
    why: `부서 ${depts.join('·')}`,
    emails: new Set(rows.map((m) => m.email).filter(Boolean)),
    objectIds: new Set(rows.map((m) => m.objectId).filter(Boolean)),
  });
  return out;
}

async function pickChats(app: App, convs: ConvRef[], t: Target): Promise<ConvRef[]> {
  const picked: ConvRef[] = [];
  for (const c of convs) {
    const who = await identify(app, c);
    if ((who.objectId && t.objectIds.has(who.objectId)) || who.emails.some((m) => t.emails.has(m))) picked.push(c);
  }
  return picked;
}

export function handleStatus(app: App, eventId: number): Promise<NotifyResult> {
  return serial(eventId, async () => {
    const e = await getEvent(eventId);
    if (!e) return { ok: false, result: 'event-not-found' };

    const state = getEventState(eventId);
    if (state.lastStatus === e.status) return { ok: true, result: 'same-status' };

    await retireCards(app, e);

    if (!HUMAN.includes(e.status)) {
      setEventState(eventId, { lastStatus: e.status });
      return { ok: true, result: `no-card:${e.status}` };
    }

    const all = conversations();
    if (!all.length) return { ok: true, result: 'no-conversation' };

    let to = '';
    let convs: ConvRef[] = [];
    for (const t of await recipientsFor(e)) {
      convs = await pickChats(app, all, t);
      to = t.why;
      if (convs.length) break;
    }
    // lastStatus stays unset so the next change (e.g. an assignee is set) tries again
    if (!convs.length) {
      console.log(`notify: event ${eventId} ${e.status} -> no recipient with a bot chat (${to})`);
      return { ok: true, result: 'no-recipient', to };
    }

    const card = buildEventCard(await loadCardData(e));
    const cards = { ...(getEventState(eventId).cards ?? {}) };
    let sent = 0;
    for (const c of convs) {
      try {
        const res = await app.send(c.id, asMessage(card));
        cards[c.id] = { activityId: res.id, status: e.status };
        sent++;
      } catch (err) {
        console.warn(`send failed (${eventId}, ${c.id}): ${(err as Error).message}`);
      }
    }
    if (sent > 0) setEventState(eventId, { lastStatus: e.status, cards });
    console.log(`notify: event ${eventId} ${e.status} -> ${sent}/${convs.length} (${to})`);
    return { ok: sent > 0, result: sent > 0 ? 'sent' : 'send-failed', sent, to };
  });
}

const sameSecret = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

export function registerNotify(app: App) {
  const secret = process.env.NOTIFY_SECRET;
  if (!secret) console.warn('NOTIFY_SECRET is not set: /notify is disabled');

  app.server.registerRoute('POST', '/notify', async ({ body, headers }) => {
    const given = [headers['x-notify-secret']].flat()[0] ?? '';
    if (!secret || !sameSecret(String(given), secret)) return { status: 401, body: { error: 'unauthorized' } };

    const id = Number((body as any)?.eventId);
    if (!Number.isInteger(id) || id <= 0) return { status: 400, body: { error: 'eventId required' } };

    try {
      const r = await handleStatus(app, id);
      return { status: r.ok ? 200 : 502, body: r };
    } catch (err) {
      console.error(`notify failed (${id}): ${(err as Error).message}`);
      return { status: 500, body: { error: 'internal' } };
    }
  });
}
