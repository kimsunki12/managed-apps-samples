import fs from 'node:fs';
import path from 'node:path';
import { App } from '@microsoft/teams.apps';
import { buildSummaryCard } from './summaryCard.js';
import { APP_URL } from './eventCard.js';
import { compactRegionTable, restyleHeader, stackActionRow } from './restyle.js';
import { posterFor } from './poster.js';
import { registerNotify } from './notify.js';
import { handleCardAction, textBody } from './actions.js';
import { saveConversation } from './store.js';

const cards: Record<string, any> = JSON.parse(
  fs.readFileSync(path.resolve(process.cwd(), 'assets', 'cards.json'), 'utf-8')
);

// cards.json embeds old poster images (one with the wrong title), so every poster is regenerated from its title at load time
function swapPoster(n: any) {
  if (Array.isArray(n)) return n.forEach(swapPoster);
  if (!n || typeof n !== 'object') return;
  if (n.type === 'Image' && n.width === '84px' && n.altText) n.url = posterFor(n.altText);
  Object.values(n).forEach(swapPoster);
}

const app = new App();

// every personal chat that has talked to the bot or installed it is kept; notify.ts picks the event's assignees or department from them
function remember(activity: {
  conversation?: { id?: string; conversationType?: string };
  from?: { id?: string; name?: string; aadObjectId?: string; email?: string };
}) {
  const c = activity.conversation;
  if (!c?.id || c.conversationType !== 'personal') return;
  saveConversation({
    id: c.id,
    userId: activity.from?.id ?? '',
    userName: activity.from?.name ?? '',
    aadObjectId: (activity.from?.aadObjectId ?? '').toLowerCase() || undefined,
    email: (activity.from?.email ?? '').toLowerCase() || undefined,
  });
}

app.on('install.add', async ({ activity }) => {
  remember(activity);
});

registerNotify(app);

function demoSummaryCard() {
  const url = APP_URL;
  return buildSummaryCard({
    dateText: '10월 6일 (화) · Prize Ops',
    stats: [
      { value: 3, label: '처리 대기', alert: true },
      { value: 3, label: '진행 중' },
      { value: 1, label: '어제 새 메일' },
      { value: 0, label: '어제 완료' },
    ],
    todoCount: 3,
    url,
    items: [
      { title: '군체', sub: '오리지널 티켓 · 2,500매', thumb: posterFor('군체'), badge: '가이드 검수', badgeStyle: 'Accent', meta: '10/15 시작 · 6/7단계' },
      { title: '와일드 씽', sub: 'A3 포스터 · 2,000개', thumb: posterFor('와일드 씽'), badge: '배분 검수', badgeStyle: 'Accent', meta: '10/22 시작 · 4/7단계' },
      { title: '와일드 씽', sub: '아트카드 세트 · 1,500개', thumb: posterFor('와일드 씽'), badge: '정보 입력', badgeStyle: 'Attention', meta: '10/29 시작 · 2/7단계' },
    ],
  });
}

for (const [name, card] of Object.entries(cards)) {
  if (name === '9시요약') continue;
  swapPoster(card);
  restyleHeader(card);
  stackActionRow(card);
  compactRegionTable(card);
}
cards['9시요약'] = demoSummaryCard();

app.on('message', async ({ send, activity }) => {
  remember(activity);
  if (activity.value) {
    await send('버튼 입력을 받았습니다. 지금은 데모라 실제 처리는 연결 전입니다.');
    return;
  }

  if ((activity.text ?? '').includes('카드')) {
    for (const [name, card] of Object.entries(cards)) {
      console.log(`send card: ${name}`);
      await send({
        type: 'message',
        attachments: [{ contentType: 'application/vnd.microsoft.card.adaptive', content: card }],
      });
    }
    return;
  }

  await send('"카드"라고 보내면 샘플 카드 6장을 보내드립니다.');
});

app.on('card.action', async ({ activity }) => {
  remember(activity);
  const action = activity.value?.action;
  const data = (action?.data ?? {}) as Record<string, unknown>;
  const eventId = Number(data.eventId);
  const convId = activity.conversation?.id;
  if (!Number.isInteger(eventId) || eventId <= 0 || !convId) {
    return textBody('이 카드는 샘플이라 실제 처리는 연결되어 있지 않아요.');
  }
  try {
    return await handleCardAction(app, {
      eventId,
      cardStatus: String(data.status ?? ''),
      verb: String(action?.verb ?? data.verb ?? ''),
      data,
      user: activity.from?.name ?? '',
      convId,
      activityId: activity.replyToId,
    });
  } catch (err) {
    console.error(`card action failed (${eventId}): ${(err as Error).message}`);
    return textBody('처리 중 문제가 생겼어요. 잠시 후 다시 눌러 주세요.');
  }
});

app.start(process.env.PORT || 3978).catch(console.error);
