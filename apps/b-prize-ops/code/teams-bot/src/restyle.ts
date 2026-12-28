const stepIcon = (bar: any, failed: boolean) => {
  if (bar.value === 0) return { type: 'Icon', name: 'Circle', size: 'Small', color: 'Default', horizontalAlignment: 'Center' };
  if (bar.color === 'Good') return { type: 'Icon', name: 'CheckmarkCircle', style: 'Filled', size: 'Small', color: 'Good', horizontalAlignment: 'Center' };
  if (failed) return { type: 'Icon', name: 'DismissCircle', style: 'Filled', size: 'Small', color: 'Attention', horizontalAlignment: 'Center' };
  return { type: 'Icon', name: 'ArrowCircleRight', style: 'Filled', size: 'Small', color: 'Accent', horizontalAlignment: 'Center' };
};

// icon | text | buttons in one row squeezes the text on narrow widths, so put the buttons under the text
export function stackActionRow(card: any) {
  const walk = (n: any) => {
    if (Array.isArray(n)) return n.forEach(walk);
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n.items)) {
      n.items = n.items.flatMap((it: any) => {
        const cols = it?.type === 'ColumnSet' ? it.columns : null;
        const actions = cols?.[cols.length - 1]?.items?.[0];
        if (cols?.length === 3 && actions?.type === 'ActionSet') {
          it.columns = cols.slice(0, 2);
          actions.spacing = 'Medium';
          return [it, actions];
        }
        return [it];
      });
    }
    Object.values(n).forEach(walk);
  };
  walk(card);
  return card;
}

// fixed 50/60/45px columns leave the region name almost no width on a phone (~220pt inside the card),
// so each row becomes: name + "극장 N곳 · 비율" on the left, quantity on the right
export function compactRegionTable(card: any) {
  const isHeader = (n: any) =>
    n?.type === 'ColumnSet' && n.columns?.length === 4 && n.columns.slice(1).every((c: any) => /^\d+px$/.test(c.width));
  const isRow = (n: any) =>
    n?.type === 'ColumnSet' && n.columns?.length === 6 && n.columns[0]?.items?.[0]?.name === 'ChevronRight';

  const walk = (n: any) => {
    if (Array.isArray(n)) return n.forEach(walk);
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n.items)) {
      n.items = n.items.map((it: any) => {
        if (isHeader(it)) {
          const label = it.columns[0].items[0];
          label.spacing = 'Medium';
          return label;
        }
        if (isRow(it)) {
          const [chevron, nameCol, flagCol, theaterCol, qtyCol, pctCol] = it.columns;
          const flag = flagCol.items?.[0];
          it.columns = [
            chevron,
            {
              type: 'Column',
              width: 'stretch',
              verticalContentAlignment: 'Center',
              items: [
                nameCol.items[0],
                {
                  type: 'TextBlock',
                  text: `극장 ${theaterCol.items[0].text} · ${pctCol.items[0].text}`,
                  wrap: true,
                  size: 'Small',
                  isSubtle: true,
                  spacing: 'None',
                },
                ...(flag ? [{ ...flag, spacing: 'Small' }] : []),
              ],
            },
            {
              type: 'Column',
              width: 'auto',
              verticalContentAlignment: 'Center',
              items: [{ type: 'TextBlock', text: `${qtyCol.items[0].text}개`, weight: 'Bolder', horizontalAlignment: 'Right' }],
            },
          ];
        }
        return it;
      });
    }
    Object.values(n).forEach(walk);
  };
  walk(card);
  return card;
}

export function restyleHeader(card: any) {
  const header = card.body?.[0];
  if (!header?.backgroundImage) return card;

  delete header.backgroundImage;
  header.style = 'emphasis';

  let failed = false;
  const scan = (n: any) => {
    if (Array.isArray(n)) return n.forEach(scan);
    if (!n || typeof n !== 'object') return;
    if (n.type === 'Badge' && /실패/.test(n.text)) failed = true;
    Object.values(n).forEach(scan);
  };
  scan(header);

  const walk = (n: any) => {
    if (Array.isArray(n)) return n.forEach(walk);
    if (!n || typeof n !== 'object') return;
    if (n.color === 'Light') delete n.color;
    if (n.type === 'Column' && n.items?.[0]?.type === 'ProgressBar') {
      const [bar, label] = n.items;
      n.items = [stepIcon(bar, failed), label];
      label.horizontalAlignment = 'Center';
      label.text = String(label.text).replace(/^✓\s*/, '');
      label.spacing = 'ExtraSmall';
    }
    Object.values(n).forEach(walk);
  };
  walk(header);
  return card;
}
