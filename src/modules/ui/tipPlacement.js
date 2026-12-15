// Where an info tooltip opens (owner brief 2026-12-15). It prefers its own side (left-aligned and above the icon) and flips to the other side when the preferred one would be
// cut by the edge of the screen: to the left when there is no room on the right, below when there is no room above. Pure: the caller measures.

const MARGIN = 8
const GAP = 4

/**
 * @param {{left:number,right:number,top:number,bottom:number}} anchor  the icon's rectangle
 * @param {{width:number,height:number}} size                           the tooltip's own size
 * @param {{width:number,height:number}} viewport
 * @param {'left'|'right'} [prefer]                                     which edge of the icon the tooltip lines up with first
 * @returns {{ x: 'left'|'right', y: 'up'|'down' }}  `x: 'left'` lines the tooltip's left edge up with the icon and grows rightwards; `y: 'up'` puts it above the icon
 */
export function tipPlacement(anchor, size, viewport, prefer = 'left') {
  const fitsRight = anchor.left + size.width <= viewport.width - MARGIN // grows rightwards from the icon
  const fitsLeft = anchor.right - size.width >= MARGIN // grows leftwards from the icon
  let x = prefer
  if (prefer === 'left' && !fitsRight && fitsLeft) x = 'right'
  else if (prefer === 'right' && !fitsLeft && fitsRight) x = 'left'
  const room = { up: anchor.top - GAP - MARGIN, down: viewport.height - anchor.bottom - GAP - MARGIN }
  let y = 'up'
  if (room.up < size.height && room.down >= size.height) y = 'down'
  else if (room.up < size.height && room.down < size.height) y = room.down > room.up ? 'down' : 'up' // neither fits: the roomier side
  return { x, y }
}
