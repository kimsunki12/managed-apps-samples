export type SummaryItem = {
  title: string;
  sub: string;
  thumb: string;
  badge: string;
  badgeStyle: 'Accent' | 'Attention' | 'Good' | 'Warning';
  meta: string;
};

export type SummaryData = {
  dateText: string;
  stats: { value: number; label: string; alert?: boolean }[];
  todoCount: number;
  items: SummaryItem[];
  url: string;
};

const center = { verticalContentAlignment: 'Center' } as const;

function statTile(s: SummaryData['stats'][number]) {
  return {
    type: 'Column',
    width: 'stretch',
    style: 'default',
    showBorder: true,
    roundedCorners: true,
    items: [
      {
        type: 'TextBlock',
        text: String(s.value),
        wrap: true,
        size: 'ExtraLarge',
        weight: 'Bolder',
        color: s.alert ? 'Attention' : 'Default',
        horizontalAlignment: 'Center',
      },
      {
        type: 'TextBlock',
        text: s.label,
        wrap: true,
        size: 'Small',
        isSubtle: true,
        spacing: 'None',
        horizontalAlignment: 'Center',
      },
    ],
  };
}

function itemRow(it: SummaryItem, url: string) {
  return {
    type: 'Container',
    spacing: 'Small',
    separator: true,
    selectAction: { type: 'Action.OpenUrl', url },
    items: [
      {
        type: 'ColumnSet',
        columns: [
          {
            type: 'Column',
            width: 'auto',
            ...center,
            items: [{ type: 'Image', url: it.thumb, width: '32px' }],
          },
          {
            type: 'Column',
            width: 'stretch',
            ...center,
            items: [
              { type: 'TextBlock', text: it.title, wrap: true, weight: 'Bolder' },
              { type: 'TextBlock', text: it.sub, wrap: true, size: 'Small', isSubtle: true, spacing: 'None' },
            ],
          },
          {
            type: 'Column',
            width: 'auto',
            ...center,
            items: [
              { type: 'Badge', text: it.badge, style: it.badgeStyle, appearance: 'Tint', fallback: 'drop' },
              {
                type: 'TextBlock',
                text: it.meta,
                wrap: true,
                size: 'Small',
                isSubtle: true,
                spacing: 'Small',
                horizontalAlignment: 'Right',
              },
            ],
          },
        ],
      },
    ],
  };
}

export function buildSummaryCard(d: SummaryData) {
  return {
    type: 'AdaptiveCard',
    version: '1.5',
    msteams: { width: 'Full' },
    body: [
      {
        type: 'Container',
        style: 'emphasis',
        bleed: true,
        items: [
          { type: 'Badge', text: '매일 오전 9시', style: 'Accent', appearance: 'Filled', icon: 'WeatherSunny', fallback: 'drop' },
          { type: 'TextBlock', text: '오늘의 경품 현황', wrap: true, size: 'ExtraLarge', weight: 'Bolder', spacing: 'Small' },
          { type: 'TextBlock', text: d.dateText, wrap: true, size: 'Small', isSubtle: true, spacing: 'None' },
          { type: 'ColumnSet', spacing: 'Large', columns: d.stats.map(statTile) },
        ],
      },
      {
        type: 'Container',
        showBorder: true,
        roundedCorners: true,
        spacing: 'Large',
        items: [
          {
            type: 'ColumnSet',
            columns: [
              {
                type: 'Column',
                width: 'auto',
                ...center,
                items: [{ type: 'Icon', name: 'TaskListSquareLtr', size: 'Small', color: 'Accent', fallback: 'drop' }],
              },
              {
                type: 'Column',
                width: 'auto',
                ...center,
                items: [{ type: 'TextBlock', text: '오늘 처리할 일', wrap: true, weight: 'Bolder' }],
              },
              {
                type: 'Column',
                width: 'auto',
                ...center,
                items: [{ type: 'Badge', text: `${d.todoCount}건`, style: 'Attention', appearance: 'Tint', fallback: 'drop' }],
              },
              {
                type: 'Column',
                width: 'stretch',
                ...center,
                items: [
                  { type: 'TextBlock', text: '눌러서 앱으로 이동', wrap: true, size: 'Small', isSubtle: true, horizontalAlignment: 'Right' },
                ],
              },
            ],
          },
          ...d.items.map((it) => itemRow(it, d.url)),
        ],
      },
    ],
    actions: [{ type: 'Action.OpenUrl', title: '전체 현황 보기', url: d.url }],
  };
}
