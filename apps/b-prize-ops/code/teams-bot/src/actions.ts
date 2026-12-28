import type { App } from '@microsoft/teams.apps';
import { addActivityLog, assigneeEmailsOf, getDeptMembers, getEvent, missingFor, retryTarget, updateEvent, userEmail } from './graph.js';
import { EVENT_TYPES, FIELD_BY_KEY, HUMAN, INPUT_FIELDS, MAIL_FIELDS, labelOf, primaryAction, type EventData, type Status } from './model.js';
import { buildEventCard, doneCard, heldCard } from './eventCard.js';
import { identify, loadCardData, retireCards, serial } from './notify.js';
import { conversation, getEventState, setEventState } from './store.js';

export type CardAction = {
  eventId: number;
  cardStatus: string;
  verb: string;
  data: Record<string, unknown>;
  user: string;
  convId: string;
  // the card message that was pressed, kept so later status changes can retire it
  activityId?: string;
};

const EDITABLE = new Set([...INPUT_FIELDS, ...MAIL_FIELDS].map((f) => f.key));

export const cardBody = (card: unknown) => ({ statusCode: 200 as const, type: 'application/vnd.microsoft.card.adaptive' as const, value: card as any });
export const textBody = (text: string) => ({ statusCode: 200 as const, type: 'application/vnd.microsoft.activity.message' as const, value: text });

// the card sends the real column names as input ids. Booleans come back as '예' / '아니오'
function readInputs(e: EventData, data: Record<string, unknown>) {
  const fields = { ...e.fields };
  let type = e.type;
  for (const [k, v] of Object.entries(data)) {
    const s = String(v ?? '').trim();
    if (k === 'EventType') {
      if (EVENT_TYPES.includes(s) || s === e.type) type = s;
    } else if (EDITABLE.has(k)) {
      fields[k] = k === 'UntilExhausted' ? (s === '예' || s === 'true' ? 'true' : 'false') : s;
    }
  }
  return { fields, type };
}

// only the columns that changed, typed for SharePoint
function toPatch(before: EventData, fields: Record<string, string>, type: string) {
  const patch: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(fields)) {
    const was = before.fields[k] ?? '';
    if (k === 'UntilExhausted' ? (was === 'true') === (v === 'true') : was === v) continue;
    const kind = FIELD_BY_KEY[k]?.kind;
    patch[k] = kind === 'num' ? (v === '' ? null : Number(v.replace(/,/g, ''))) : kind === 'bool' ? v === 'true' : kind === 'date' ? v || null : v;
  }
  if (type !== before.type) patch.EventType = type;
  return patch;
}

// same gate as the Managed App: 정보 입력 needs everything COS will ask for, 배분 검수 needs what is still missing for COS
async function missingKeys(e: EventData, fields: Record<string, string>, type: string): Promise<string[]> {
  const probe = { ...e, type };
  if (e.status === '정보입력대기') {
    const [a, c] = await Promise.all([missingFor(probe, 'alloc', fields), missingFor(probe, 'cos', fields)]);
    return [...new Set([...a, ...c])];
  }
  if (e.status === '배분안검수') return missingFor(probe, 'cos', fields);
  return [];
}

const shown = (v: unknown) => (v === null || v === '' ? '(비움)' : String(v));

// 설계안 2.3: COS 등록 sends the main assignee's Fabrikam employee id (evntChrgrID), so the step is blocked without it
async function cosBlocker(e: EventData): Promise<string | null> {
  if (!e.assigneeId) return '주 담당자를 먼저 지정해 주세요 · COS 등록 담당자 ID로 씁니다';
  const email = await userEmail(e.assigneeId);
  let members;
  try {
    members = await getDeptMembers();
  } catch (err) {
    console.warn(`DeptMembers read failed: ${(err as Error).message}`);
    return '부서 구성원 명단을 읽지 못했어요 · 잠시 후 다시 눌러 주세요';
  }
  const m = email ? members.find((x) => x.active && x.email === email) : undefined;
  if (!m?.empId) return '주 담당자의 Fabrikam 사번이 없어요 · 기준정보 > 부서 구성원에서 Fabrikam 사번을 입력해 주세요';
  return null;
}

function noteFor(next: Status, retry: boolean) {
  if (retry) return `다시 시도했어요 · ${next}부터 이어서 해요`;
  switch (next) {
    case '배분중': return '승인했어요 · 배분을 계산하고 있어요';
    case 'COS등록대기': return '승인했어요 · COS 등록을 시작해요';
    case '완료': return '승인했어요 · 현장 공지를 마쳤어요';
    default: return `승인했어요 · 다음 단계는 ${next}예요`;
  }
}

export function handleCardAction(app: App, a: CardAction) {
  return serial(a.eventId, async () => {
    const e = await getEvent(a.eventId);
    if (!e) return textBody('이벤트를 찾지 못했어요. 앱에서 확인해 주세요.');

    // the card was built for another status: someone already handled it
    if (e.status !== a.cardStatus) {
      return cardBody(doneCard(e, '이미 처리된 카드예요', 'good', { lines: [`현재 상태: ${e.status}`, '앱에서 최신 상태를 확인해 주세요'] }));
    }

    const hold = a.verb === 'hold';
    const act = hold ? { label: '보류', next: '보류' as Status } : primaryAction(e);
    if (!act) return cardBody(doneCard(e, '지금은 처리할 수 있는 단계가 아니에요', 'attention'));

    const { fields, type } = hold ? { fields: e.fields, type: e.type } : readInputs(e, a.data);
    const patch = hold ? {} : toPatch(e, fields, type);
    const retry = !hold && e.status === '오류';

    // a card with the typed values kept and a red line on top
    const reject = async (notice: string) => cardBody(buildEventCard({ ...(await loadCardData({ ...e, type, fields })), notice }));

    if (!hold) {
      const bad = Object.entries(patch).filter(([k, v]) => FIELD_BY_KEY[k]?.kind === 'num' && typeof v === 'number' && !Number.isFinite(v));
      if (bad.length) return reject(`숫자만 입력해 주세요: ${bad.map(([k]) => labelOf(k)).join(', ')}`);
      const missing = await missingKeys(e, fields, type);
      if (missing.length) return reject(`필수 항목을 채워 주세요: ${missing.map(labelOf).join(', ')}`);
    }

    const next: Status = retry ? await retryTarget(e.id) : act.next;
    if (next === 'COS등록대기') {
      const blocked = await cosBlocker(e);
      if (blocked) return reject(blocked);
    }

    // the SharePoint trigger will report this change to /notify a minute later; recording it first makes that call a no-op
    const before = getEventState(e.id).lastStatus;
    setEventState(e.id, { lastStatus: next });
    try {
      await updateEvent(e.id, { ...patch, Status: next });
    } catch (err) {
      setEventState(e.id, { lastStatus: before });
      console.error(`action failed (${e.id} ${a.verb}): ${(err as Error).message}`);
      return reject('저장하지 못했어요. 잠시 후 다시 눌러 주세요');
    }

    const changed = Object.entries(patch).map(([k, v]) => `${labelOf(k)}=${shown(v)}`);
    const detail = `${act.label.replace(' →', '')} (Teams 카드)${changed.length ? ` · 입력: ${changed.join(', ')}` : ''}`;
    try {
      // 대신 처리 (설계안 6.3): the event has assignees and the person who pressed is not one of them
      const conv = conversation(a.convId);
      const actorEmail = conv ? (await identify(app, conv)).emails[0] : undefined;
      const assignees = await assigneeEmailsOf(e);
      const onBehalf = actorEmail ? assignees.length > 0 && !assignees.includes(actorEmail) : undefined;
      await addActivityLog({
        eventId: e.id, actor: `${a.user || 'Teams 사용자'} (Teams)`, from: e.status, to: next, detail,
        department: e.department, actorEmail, onBehalf,
      });
    } catch (err) {
      // the status already moved, so a missing log row must not turn the approval into an error
      console.warn(`activity log failed (${e.id}): ${(err as Error).message}`);
    }

    const e2 = (await getEvent(e.id)) ?? { ...e, status: next, type, fields };
    await retireCards(app, e2, a.convId);

    const cards = { ...(getEventState(e.id).cards ?? {}) };
    delete cards[a.convId];
    let card: unknown;
    if (HUMAN.includes(next)) {
      card = buildEventCard(await loadCardData(e2));
      if (a.activityId) cards[a.convId] = { activityId: a.activityId, status: next };
    } else if (next === '보류') {
      card = heldCard(e2, '보류했어요', [`처리: ${a.user || 'Teams 사용자'}`, '다시 진행하려면 보류 해제를 눌러 주세요']);
      if (a.activityId) cards[a.convId] = { activityId: a.activityId, status: next };
    } else {
      card = doneCard(e2, noteFor(next, retry), 'good', { lines: [`처리: ${a.user || 'Teams 사용자'} · 현재 상태: ${e2.status}`] });
    }
    setEventState(e.id, { cards });
    console.log(`action: event ${e.id} ${a.verb} ${e.status} -> ${next} by ${a.user}`);
    return cardBody(card);
  });
}
