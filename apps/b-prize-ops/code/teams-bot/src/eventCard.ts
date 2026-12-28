import { posterFor } from './poster.js';
import {
  EVENT_TYPES, FIELD_BY_KEY, INPUT_FIELDS, MAIL_FIELDS, STEPS, labelOf, primaryAction, stepIndex,
  type EventData, type FieldMeta, type SiteRow, type Status,
} from './model.js';

export const APP_URL =
  process.env.APP_URL ??
  'https://play.managedapps.cloud.microsoft/apps/<APP_ID_CDX>';

export type CardData = {
  event: EventData;
  sites: SiteRow[];
  // required columns still empty, by stage (see requiredFor in graph.ts)
  allocMissing: string[];
  cosMissing: string[];
  // shown right under the header, e.g. when the last button press did not go through
  notice?: string;
};

const MAX_BYTES = 26_000;
const num = (n: number) => n.toLocaleString('ko-KR');
const qtyOf = (s: SiteRow) => s.final ?? s.draft;

const t = (text: string, o: Record<string, unknown> = {}) => ({ type: 'TextBlock', text, wrap: true, ...o });
const center = { verticalContentAlignment: 'Center' } as const;
const icon = (name: string, color: string, size = 'Small') => ({ type: 'Icon', name, size, color, fallback: 'drop' });
const col = (items: unknown[], width: string = 'auto', o: Record<string, unknown> = {}) => ({ type: 'Column', width, items, ...center, ...o });

const BADGE: Partial<Record<Status, { text: string; style: string; icon: string }>> = {
  정보입력대기: { text: '정보 입력 대기', style: 'Attention', icon: 'Edit' },
  배분안검수: { text: '배분 검수 대기', style: 'Accent', icon: 'DataBarVertical' },
  업무가이드검수: { text: '가이드 검수 대기', style: 'Accent', icon: 'DocumentPdf' },
  오류: { text: '처리 오류', style: 'Attention', icon: 'ErrorCircle' },
  완료: { text: '완료', style: 'Good', icon: 'CheckmarkCircle' },
  보류: { text: '보류', style: 'Default', icon: 'Clock' },
};

function periodText(e: EventData) {
  if (!e.start) return '';
  const end = e.end && e.end !== e.start ? (e.end.slice(0, 4) === e.start.slice(0, 4) ? e.end.slice(5) : e.end) : '';
  return end ? `${e.start} – ${end}` : e.start;
}

function stepRow(status: Status) {
  const cur = status === '오류' ? 2 : status === '보류' ? 1 : stepIndex(status);
  const failed = status === '오류';
  const stepIcon = (i: number) => {
    if (i < cur) return { type: 'Icon', name: 'CheckmarkCircle', style: 'Filled', size: 'Small', color: 'Good', horizontalAlignment: 'Center' };
    if (i === cur) {
      return failed
        ? { type: 'Icon', name: 'DismissCircle', style: 'Filled', size: 'Small', color: 'Attention', horizontalAlignment: 'Center' }
        : { type: 'Icon', name: 'ArrowCircleRight', style: 'Filled', size: 'Small', color: 'Accent', horizontalAlignment: 'Center' };
    }
    return { type: 'Icon', name: 'Circle', size: 'Small', color: 'Default', horizontalAlignment: 'Center' };
  };
  return {
    type: 'ColumnSet',
    spacing: 'Large',
    columns: STEPS.map((label, i) => ({
      type: 'Column',
      width: 'stretch',
      spacing: 'Small',
      items: [
        stepIcon(i),
        t(label, { size: 'Small', horizontalAlignment: 'Center', spacing: 'ExtraSmall', weight: i === cur ? 'Bolder' : 'Default', isSubtle: i > cur }),
      ],
    })),
  };
}

function header(e: EventData) {
  const b = BADGE[e.status] ?? { text: e.status, style: 'Default', icon: 'Info' };
  const sub = [e.prize, periodText(e), e.qty == null ? '' : `${num(e.qty)}개`, `메일 ${e.mailCount}통`].filter(Boolean).join(' · ');
  return {
    type: 'Container',
    style: 'emphasis',
    bleed: true,
    items: [
      {
        type: 'ColumnSet',
        columns: [
          col([{ type: 'Image', url: posterFor(e.title || '새 이벤트'), width: '84px', altText: e.title }]),
          col(
            [
              { type: 'Badge', text: b.text, style: b.style, appearance: 'Filled', icon: b.icon, fallback: 'drop' },
              t(e.title || '(영화명 없음)', { size: 'ExtraLarge', weight: 'Bolder', spacing: 'Small' }),
              t(sub, { size: 'Small', spacing: 'None' }),
            ],
            'stretch'
          ),
        ],
      },
      stepRow(e.status),
    ],
  };
}

// accent box: icon + text, buttons under the text so the text keeps its width on a phone
function actionBox(o: { style: 'accent' | 'attention' | 'good'; icon: string; title: string; lines: string[]; warn?: string; actions: unknown[] }) {
  return {
    type: 'Container',
    style: o.style === 'attention' ? 'emphasis' : o.style,
    showBorder: true,
    roundedCorners: true,
    spacing: 'Large',
    items: [
      {
        type: 'ColumnSet',
        columns: [
          col([icon(o.icon, o.style === 'attention' ? 'Attention' : o.style === 'good' ? 'Good' : 'Accent', 'Medium')]),
          col(
            [
              t(o.title, { weight: 'Bolder', size: 'Medium' }),
              ...o.lines.map((l) => t(l, { size: 'Small', spacing: 'None' })),
              ...(o.warn ? [t(o.warn, { size: 'Small', weight: 'Bolder', spacing: 'Small' })] : []),
            ],
            'stretch'
          ),
        ],
      },
      ...(o.actions.length ? [{ type: 'ActionSet', spacing: 'Medium', actions: o.actions }] : []),
    ],
  };
}

const exec = (e: EventData, verb: string, title: string, extra: Record<string, unknown> = {}) => ({
  type: 'Action.Execute',
  title,
  verb,
  data: { verb, eventId: e.id, status: e.status },
  ...extra,
});
const holdBtn = (e: EventData) => exec(e, 'hold', '보류', { associatedInputs: 'none' });
const openApp = (title = '앱에서 자세히 보기') => ({ type: 'Action.OpenUrl', title, url: APP_URL });

function sectionTitle(iconName: string, title: string, right?: { badge?: string; text?: string }) {
  return {
    type: 'ColumnSet',
    columns: [
      col([icon(iconName, 'Accent')]),
      col([t(title, { weight: 'Bolder' })]),
      ...(right?.badge ? [col([{ type: 'Badge', text: right.badge, style: 'Attention', appearance: 'Tint', fallback: 'drop' }])] : []),
      col([t(right?.text ?? '', { size: 'Small', isSubtle: true, horizontalAlignment: 'Right' })], 'stretch'),
    ],
  };
}

function inputFor(f: FieldMeta, e: EventData, required: boolean) {
  const base = { id: f.key, label: f.label, isRequired: required, errorMessage: '필수 입력이에요' };
  const cur = e.fields[f.key] ?? '';
  if (f.kind === 'bool') {
    return { type: 'Input.ChoiceSet', ...base, isRequired: false, value: cur === 'true' ? '예' : '아니오', choices: [{ title: '아니오', value: '아니오' }, { title: '예', value: '예' }] };
  }
  if (f.kind === 'choice') {
    return {
      type: 'Input.ChoiceSet', ...base, value: f.options?.includes(cur) ? cur : '', placeholder: '선택',
      choices: (f.options ?? []).map((o) => ({ title: o, value: o })),
    };
  }
  if (f.kind === 'date') return { type: 'Input.Date', ...base, value: cur };
  return {
    type: 'Input.Text', ...base, value: cur, placeholder: f.placeholder,
    ...(f.kind === 'num' ? { regex: '^\\d*$', errorMessage: '숫자만 입력해 주세요' } : {}),
  };
}

const typeInput = (e: EventData) => ({
  type: 'Input.ChoiceSet',
  id: 'EventType',
  label: '이벤트 유형',
  value: e.type,
  choices: (EVENT_TYPES.includes(e.type) ? EVENT_TYPES : [e.type, ...EVENT_TYPES]).map((o) => ({ title: o, value: o })),
});

function pairRows(inputs: unknown[]) {
  const rows: unknown[] = [];
  for (let i = 0; i < inputs.length; i += 2) {
    rows.push({
      type: 'ColumnSet',
      columns: inputs.slice(i, i + 2).map((x) => ({ type: 'Column', width: 'stretch', items: [x] })),
    });
  }
  return rows;
}

function inputBox(e: EventData, required: string[], withAll: boolean) {
  const empty = required.filter((k) => !(e.fields[k] ?? '').trim());
  const isReq = (k: string) => required.includes(k);
  const mailFirst = MAIL_FIELDS.filter((f) => empty.includes(f.key));
  const rest = withAll ? INPUT_FIELDS.filter((f) => f.key !== 'UntilExhausted') : INPUT_FIELDS.filter((f) => empty.includes(f.key));
  const fields = [...mailFirst, ...rest.filter((f) => !mailFirst.includes(f))];
  const inputs: unknown[] = fields.map((f) => inputFor(f, e, isReq(f.key)));
  if (withAll) inputs.push(typeInput(e), inputFor(FIELD_BY_KEY.UntilExhausted, e, false));
  if (!inputs.length) return null;
  return {
    type: 'Container',
    showBorder: true,
    roundedCorners: true,
    spacing: 'Large',
    items: [sectionTitle('Edit', '실무자 입력', { badge: empty.length ? `필수 ${empty.length}개` : undefined, text: '* 표시만 필수' }), ...pairRows(inputs)],
  };
}

function infoBox(e: EventData) {
  const facts = [
    { title: '경품', value: [e.prize, e.qty == null ? '' : `${num(e.qty)}개`].filter(Boolean).join(' · ') || '-' },
    { title: '기간', value: periodText(e) || '-' },
    ...(e.fields.Distributor ? [{ title: '배급사', value: e.fields.Distributor }] : []),
    ...(e.fields.Shipper ? [{ title: '배송사', value: e.fields.Shipper }] : []),
    { title: '이벤트 유형', value: e.type },
    { title: '출처', value: `메일 ${e.mailCount}통` },
  ];
  return {
    type: 'Container',
    showBorder: true,
    roundedCorners: true,
    spacing: 'Large',
    items: [
      {
        type: 'ColumnSet',
        columns: [
          col([icon('Mail', 'Accent')]),
          col([t('메일에서 자동으로 채운 정보', { weight: 'Bolder' })]),
          col([{ type: 'Badge', text: 'AI', style: 'Accent', appearance: 'Tint', icon: 'Sparkle', fallback: 'drop' }]),
        ],
      },
      { type: 'FactSet', spacing: 'Small', facts },
    ],
  };
}

function regionBox(sites: SiteRow[], maxRows: number) {
  const total = sites.reduce((a, s) => a + qtyOf(s), 0);
  const active = sites.filter((s) => qtyOf(s) > 0).length;

  const groups = new Map<string, SiteRow[]>();
  for (const s of sites) groups.set(s.region, [...(groups.get(s.region) ?? []), s]);
  const regions = [...groups.entries()]
    .map(([name, rows]) => ({ name, rows: rows.sort((a, b) => qtyOf(b) - qtyOf(a)), sum: rows.reduce((a, s) => a + qtyOf(s), 0) }))
    .sort((a, b) => b.sum - a.sum);

  // zero-quantity rows are what the reviewer must see, then the biggest ones, until the card size budget is used
  const keep = new Set<number>();
  [...sites].sort((a, b) => (qtyOf(a) === 0 ? -1 : 0) - (qtyOf(b) === 0 ? -1 : 0) || qtyOf(b) - qtyOf(a)).slice(0, maxRows).forEach((s) => keep.add(s.id));

  const rows = regions.map((r, i) => {
    const zero = r.rows.filter((s) => qtyOf(s) === 0).length;
    const shown = r.rows.filter((s) => keep.has(s.id));
    const hidden = r.rows.length - shown.length;
    const pct = total ? Math.round((r.sum / total) * 100) : 0;
    return [
      {
        type: 'Container',
        spacing: 'Small',
        separator: true,
        selectAction: { type: 'Action.ToggleVisibility', targetElements: [`r${i}`, `r${i}o`, `r${i}c`] },
        items: [
          {
            type: 'ColumnSet',
            columns: [
              col([
                { type: 'Icon', id: `r${i}c`, name: 'ChevronRight', size: 'xSmall', fallback: 'drop' },
                { type: 'Icon', id: `r${i}o`, name: 'ChevronDown', size: 'xSmall', isVisible: false, fallback: 'drop' },
              ]),
              col(
                [
                  t(r.name, { weight: 'Bolder' }),
                  t(`극장 ${r.rows.length - zero}곳 · ${pct}%`, { size: 'Small', isSubtle: true, spacing: 'None' }),
                  ...(zero ? [{ type: 'Badge', text: `0개 ${zero}곳`, style: 'Attention', appearance: 'Tint', spacing: 'Small', fallback: 'drop' }] : []),
                ],
                'stretch'
              ),
              col([t(`${num(r.sum)}개`, { weight: 'Bolder', horizontalAlignment: 'Right' })]),
            ],
          },
        ],
      },
      {
        type: 'Container',
        id: `r${i}`,
        isVisible: false,
        style: 'emphasis',
        roundedCorners: true,
        spacing: 'Small',
        items: [
          ...shown.map((s) => ({
            type: 'ColumnSet',
            spacing: 'None',
            columns: [
              { type: 'Column', width: 'stretch', items: [t(qtyOf(s) === 0 ? `⚠️ ${s.name}` : s.name, { size: 'Small', ...(qtyOf(s) === 0 ? { weight: 'Bolder' } : {}) })] },
              { type: 'Column', width: 'auto', items: [t(`${num(qtyOf(s))}개`, { size: 'Small', weight: 'Bolder', horizontalAlignment: 'Right' })] },
            ],
          })),
          ...(hidden ? [t(`외 ${hidden}곳은 앱에서 확인`, { size: 'Small', isSubtle: true, spacing: 'Small' })] : []),
        ],
      },
    ];
  });

  return {
    type: 'Container',
    showBorder: true,
    roundedCorners: true,
    spacing: 'Large',
    items: [
      sectionTitle('DataBarVertical', '권역별 배분', { text: `총 ${num(total)}개 · ${active}곳` }),
      t('권역 · 눌러서 극장 보기', { size: 'Small', isSubtle: true, spacing: 'Medium' }),
      ...rows.flat(),
    ],
  };
}

function zeroWarning(sites: SiteRow[]) {
  const zero = sites.filter((s) => qtyOf(s) === 0).map((s) => s.name);
  if (!zero.length) return undefined;
  const names = zero.slice(0, 3).join(', ') + (zero.length > 3 ? ` 외 ${zero.length - 3}곳` : '');
  return `⚠️ ${names} 0개 배정 — 의도한 게 아니면 앱에서 수정해 주세요`;
}

function bodyFor(d: CardData, maxRows: number): { body: unknown[]; actions: unknown[] } {
  const { event: e, sites } = d;
  const act = primaryAction(e);
  const approve = act ? exec(e, 'approve', act.label, { style: 'positive' }) : null;

  switch (e.status) {
    case '정보입력대기': {
      const required = [...new Set([...d.allocMissing, ...d.cosMissing])];
      const empty = required.filter((k) => !(e.fields[k] ?? '').trim());
      const alt = e.type === '얼터';
      const sub = empty.length
        ? `필수 ${empty.length}개(${empty.map(labelOf).join(', ')})만 넣으면 돼요 · 나머지는 메일에서 채웠어요`
        : '필수 항목은 모두 채워져 있어요 · 확인하고 승인해 주세요';
      return {
        body: [
          actionBox({
            style: 'accent', icon: 'TaskListSquareLtr',
            title: alt ? '입력 후 승인하면 COS 등록을 시작해요' : '입력 후 승인하면 배분을 시작해요',
            lines: [sub], actions: [holdBtn(e), approve].filter(Boolean),
          }),
          inputBox(e, required, true),
          infoBox(e),
        ].filter(Boolean) as unknown[],
        actions: [openApp()],
      };
    }
    case '배분안검수': {
      const box = inputBox(e, d.cosMissing, false);
      const sub = d.cosMissing.length
        ? `COS 등록 전에 ${d.cosMissing.map(labelOf).join(', ')}이(가) 필요해요`
        : '승인하면 COS에 바로 등록돼요';
      return {
        body: [
          actionBox({ style: 'accent', icon: 'TaskListSquareLtr', title: '배분안을 확인하고 승인해 주세요', lines: [sub], warn: zeroWarning(sites), actions: [holdBtn(e), approve].filter(Boolean) }),
          box,
          sites.length ? regionBox(sites, maxRows) : t('배분 결과를 불러오지 못했어요. 앱에서 확인해 주세요.', { spacing: 'Large' }),
        ].filter(Boolean) as unknown[],
        actions: [openApp('앱에서 극장별 수정')],
      };
    }
    case '업무가이드검수': {
      const active = sites.filter((s) => qtyOf(s) > 0).length;
      const lines = [[e.cosNo ? `COS 등록 완료 · ${e.cosNo}` : 'COS 등록 완료', active ? `승인하면 극장 ${active}곳에 공지돼요` : '승인하면 현장에 공지돼요'].join(' · ')];
      // W3 는 같은 이름의 .docx 와 .pdf 를 함께 저장한다. 수정은 Word 원본에서 한다
      const docUrl = e.guideUrl ? `${e.guideUrl.split('?')[0].replace(/\.pdf$/i, '.docx')}?web=1` : '';
      return {
        body: [
          actionBox({ style: 'accent', icon: 'TaskListSquareLtr', title: '업무가이드를 확인하고 승인해 주세요', lines, actions: [holdBtn(e), approve].filter(Boolean) }),
          {
            type: 'Container', showBorder: true, roundedCorners: true, spacing: 'Large',
            items: [{
              type: 'ColumnSet',
              columns: [
                col([icon('DocumentPdf', 'Accent')]),
                col([t('업무가이드', { weight: 'Bolder' })]),
                col([t(e.guideUrl ? '눌러서 PDF 보기 · 수정은 Word에서' : '아직 가이드가 없어요', { size: 'Small', isSubtle: true, horizontalAlignment: 'Right' })], 'stretch'),
              ],
            }],
            ...(e.guideUrl ? { selectAction: { type: 'Action.OpenUrl', url: e.guideUrl } } : {}),
          },
        ],
        actions: [...(e.guideUrl ? [{ type: 'Action.OpenUrl', title: 'Word에서 수정', url: docUrl }, { type: 'Action.OpenUrl', title: 'PDF 열기', url: e.guideUrl }] : []), openApp()],
      };
    }
    case '오류': {
      const err = (e.lastError || '원인을 확인하지 못했어요. 앱에서 이력을 확인해 주세요.').slice(0, 400);
      return {
        body: [actionBox({ style: 'attention', icon: 'ErrorCircle', title: '처리 중 오류가 났어요', lines: [err, '다시 시도하면 직전 단계부터 이어서 해요'], actions: [holdBtn(e), approve].filter(Boolean) })],
        actions: [openApp()],
      };
    }
    default:
      return { body: [t(`현재 상태: ${e.status}`, { spacing: 'Large' })], actions: [openApp()] };
  }
}

export function buildEventCard(d: CardData) {
  let maxRows = 80;
  for (;;) {
    const { body, actions } = bodyFor(d, maxRows);
    const card = {
      type: 'AdaptiveCard',
      version: '1.5',
      msteams: { width: 'Full' },
      body: [header(d.event), ...(d.notice ? [t(d.notice, { color: 'Attention', weight: 'Bolder', size: 'Small', spacing: 'Large' })] : []), ...body],
      actions,
    };
    if (JSON.stringify(card).length <= MAX_BYTES || maxRows <= 10) return card;
    maxRows = Math.floor(maxRows * 0.7);
  }
}

// replaces a card that is no longer actionable (the status moved on, or it was handled in the app or another chat)
export function doneCard(e: EventData, note: string, tone: 'good' | 'attention' = 'good', o: { lines?: string[]; actions?: unknown[] } = {}) {
  return {
    type: 'AdaptiveCard',
    version: '1.5',
    msteams: { width: 'Full' },
    body: [
      header(e),
      actionBox({ style: tone, icon: tone === 'good' ? 'CheckmarkCircle' : 'ErrorCircle', title: note, lines: o.lines ?? [`현재 상태: ${e.status}`], actions: o.actions ?? [] }),
    ],
    actions: [openApp()],
  };
}

// a held event gets a release button, since a hold started from Teams should be undoable from Teams
export function heldCard(e: EventData, note: string, lines: string[]) {
  const act = primaryAction(e);
  return doneCard(e, note, 'good', { lines, actions: act ? [exec(e, 'approve', act.label)] : [] });
}
