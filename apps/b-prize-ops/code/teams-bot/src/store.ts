import fs from 'node:fs';
import path from 'node:path';

// aadObjectId / email / upn identify the person in the chat so a card goes only to the event's assignees or department (설계안 6.4).
// Chats saved by the older bot have none of them; they are filled in from the Teams member lookup on the next notification.
export type ConvRef = { id: string; userName: string; userId: string; aadObjectId?: string; email?: string; upn?: string; savedAt: string };
export type SentCard = { activityId: string; status: string };
export type EventState = { lastStatus?: string; cards?: Record<string, SentCard> };
type Data = { conversations: Record<string, ConvRef>; events: Record<string, EventState> };

const DIR = path.resolve(process.cwd(), 'data');
const FILE = path.join(DIR, 'store.json');

function load(): Data {
  try {
    const d = JSON.parse(fs.readFileSync(FILE, 'utf-8'));
    return { conversations: d.conversations ?? {}, events: d.events ?? {} };
  } catch {
    return { conversations: {}, events: {} };
  }
}

let data = load();

function flush() {
  fs.mkdirSync(DIR, { recursive: true });
  const tmp = `${FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 1));
  fs.renameSync(tmp, FILE);
}

export function saveConversation(ref: Omit<ConvRef, 'savedAt'>) {
  const old = data.conversations[ref.id];
  // keep identity learned earlier when this activity did not carry it
  const next = {
    ...ref,
    aadObjectId: ref.aadObjectId || old?.aadObjectId,
    email: ref.email || old?.email,
    upn: ref.upn || old?.upn,
  };
  if (
    old && old.userName === next.userName && old.userId === next.userId &&
    old.aadObjectId === next.aadObjectId && old.email === next.email && old.upn === next.upn
  ) return;
  data.conversations[ref.id] = { ...next, savedAt: new Date().toISOString() };
  flush();
}

export function updateConversation(id: string, patch: Pick<ConvRef, 'aadObjectId' | 'email' | 'upn'>) {
  const old = data.conversations[id];
  if (!old) return;
  saveConversation({ ...old, ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v)) });
}

export const conversations = () => Object.values(data.conversations);

export const conversation = (id: string): ConvRef | undefined => data.conversations[id];

export const getEventState = (id: number): EventState => data.events[String(id)] ?? {};

export function setEventState(id: number, patch: EventState) {
  data.events[String(id)] = { ...getEventState(id), ...patch };
  flush();
}
