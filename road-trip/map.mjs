// Draws the map and the climb as SVG. No map service is involved, so both work without a signal and nobody else learns the route.
import { STATES } from './states.mjs';
import { spotAt } from './trip.mjs';

const RAD = Math.PI / 180;
/** Albers equal-area, the usual projection for maps of the lower 48. */
const N = (Math.sin(29.5 * RAD) + Math.sin(45.5 * RAD)) / 2;
const C = Math.cos(29.5 * RAD) ** 2 + 2 * N * Math.sin(29.5 * RAD);
function project(lon, lat) {
  const r = Math.sqrt(C - 2 * N * Math.sin(lat * RAD)) / N;
  const angle = N * (lon + 96) * RAD;
  return [r * Math.sin(angle), r * Math.cos(angle)];
}
const outlines = STATES.map(([name, rings]) => [name, rings.map(ring => {
  const points = [];
  for (let i = 0; i < ring.length; i += 2) points.push(project(ring[i], ring[i + 1]));
  return points;
})]);

const esc = value => String(value).replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`);
export const LETTER = { start: 'S', stop: '•', fuel: 'F', camp: 'C', sight: '★', end: 'E' };
const PAINT = { start: 'var(--sign)', stop: 'var(--sign)', end: 'var(--sign)', fuel: 'var(--blue)', camp: 'var(--brown)', sight: 'var(--brown)' };

export function drawMap(svg, trip, state, near) {
  const width = svg.clientWidth;
  const height = svg.clientHeight;
  if (!width || !height) return;
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  const { spot, marks, done } = state;
  let frame = trip.stops.map(stop => project(stop.lon, stop.lat));
  if (near && spot) frame = [-1.9, 1.9].flatMap(d => [project(spot.lon + d, spot.lat), project(spot.lon, spot.lat + d)]);
  else if (spot) frame.push(project(spot.lon, spot.lat));
  if (!frame.length) frame = [project(-122, 47), project(-81, 26), project(-70, 44)];
  const xs = frame.map(point => point[0]);
  const ys = frame.map(point => point[1]);
  const [left, right, top, bottom] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const pad = near ? 10 : Math.min(56, width * 0.11);
  const scale = Math.min((width - pad * 2) / Math.max(right - left, 0.03), (height - pad * 2) / Math.max(bottom - top, 0.03));
  const at = ([x, y]) => [width / 2 + (x - (left + right) / 2) * scale, height / 2 + (y - (top + bottom) / 2) * scale];
  const pen = point => at(point).map(value => value.toFixed(1)).join(' ');
  const place = ({ lon, lat }) => at(project(lon, lat));

  const land = outlines.map(([, rings]) => `<path class="state" d="${rings.map(ring => `M${ring.map(pen).join('L')}Z`).join('')}"/>`).join('');
  const line = points => (points.length > 1 ? `M${points.map(point => place(point).map(value => value.toFixed(1)).join(' ')).join('L')}` : '');
  // Recorded positions show the road really taken. Where there are none, the line runs from stop to stop.
  // Stops keep the order of the route, even when one was skipped or ticked off late.
  let latest = trip.started;
  const behind = trip.stops.filter((stop, index) => marks[index] <= done && index <= Math.max(state.last, 0)).map(stop => {
    if (stop.reached > latest) latest = stop.reached;
    return [latest, stop];
  });
  const taken = [...behind, ...trip.track.map(([lat, lon, when]) => [when, { lat, lon }])].sort((a, b) => a[0].localeCompare(b[0])).map(item => item[1]);
  if (trip.started && spot) taken.push(spot);
  const drawn = trip.started ? line(taken) : '';

  const boxes = [];
  if (spot && trip.started) { const [x, y] = place(spot); boxes.push([x - 14, y - 14, x + 14, y + 14]); }
  const spots = trip.stops.map(stop => ({ stop, at: place(stop) }));
  for (const { at: [x, y] } of spots) boxes.push([x - 9, y - 9, x + 9, y + 9]);
  const free = box => box[0] > 2 && box[2] < width - 2 && box[1] > 2 && box[3] < height - 2 && boxes.every(other => box[2] < other[0] || box[0] > other[2] || box[3] < other[1] || box[1] > other[3]);
  // The ends of the trip and the nights are named first. A name that finds no room is left off.
  const rank = { end: 0, start: 0, camp: 1, sight: 2, fuel: 3, stop: 3 };
  const names = [...spots].sort((a, b) => rank[a.stop.kind] - rank[b.stop.kind]).map(({ stop, at: [x, y] }) => {
    const name = stop.name.replace(/, [A-Z]{2}$/, '');
    const w = name.length * 7 + 4;
    for (const [dx, dy, anchor] of [[13, 4.5, 'start'], [-13, 4.5, 'end'], [0, -14, 'middle'], [0, 23, 'middle']]) {
      const start = x + dx - (anchor === 'end' ? w : anchor === 'middle' ? w / 2 : 0);
      const box = [start, y + dy - 11, start + w, y + dy + 4];
      if (!free(box)) continue;
      boxes.push(box);
      return `<text x="${(x + dx).toFixed(1)}" y="${(y + dy).toFixed(1)}" text-anchor="${anchor}">${esc(name)}</text>`;
    }
    return '';
  }).join('');
  const pins = spots.map(({ stop, at: [x, y] }) => stop.kind === 'stop'
    ? `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="5" fill="${PAINT.stop}" stroke="var(--bg)" stroke-width="2"/>`
    : `<rect x="${(x - 8).toFixed(1)}" y="${(y - 8).toFixed(1)}" width="16" height="16" rx="4" fill="${PAINT[stop.kind]}" stroke="var(--bg)" stroke-width="1.5"/><text class="pic" x="${x.toFixed(1)}" y="${(y + 3.8).toFixed(1)}">${LETTER[stop.kind]}</text>`).join('');
  let here = '';
  if (spot && trip.started) { const [x, y] = place(spot); here = `<circle class="halo" cx="${x}" cy="${y}" r="20"/><circle class="here" cx="${x}" cy="${y}" r="9"/>`; }
  svg.innerHTML = `${land}<path class="plan" d="${line(trip.stops)}"/>${drawn && `<path class="casing" d="${drawn}"/><path class="done" d="${drawn}"/>`}${pins}${names}${here}`;
}

/** A pickup with a travel trailer, facing the way it is going. */
const RIG = `<g stroke="var(--ink)" stroke-width="1.4" stroke-linejoin="round"><path fill="var(--card)" d="M1 -25q0 -3 3 -3h36q5 0 6 5l1 17h-46Z"/><path fill="var(--sign)" stroke="none" d="M1.7 -13h44.6l.4 4h-45Z"/><path fill="var(--land)" d="M8 -23h9v6h-9ZM23 -23h9v14h-9Z"/><path fill="none" d="M47 -7h8"/><path fill="var(--sign)" d="M54 -13h14l4 -9q1 -2 3 -2h9q2 0 3 2l3 8 8 2q2 1 2 3v5h-46Z"/><path fill="var(--land)" d="M74 -14l2.5 -7h7l2.5 7Z"/></g><g fill="var(--ink)" stroke="var(--bg)" stroke-width="1"><circle cx="19" cy="-4" r="4.5"/><circle cx="29" cy="-4" r="4.5"/><circle cx="63" cy="-4.5" r="5"/><circle cx="91" cy="-4.5" r="5"/></g>`;

export function drawProfile(svg, trip, { marks, total, done }) {
  const width = svg.clientWidth;
  const height = svg.clientHeight;
  if (!width || trip.stops.length < 2) return void (svg.innerHTML = '');
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  const heights = trip.stops.map(stop => stop.ft);
  const low = Math.min(...heights);
  const high = Math.max(...heights, low + 1000);
  const x = mile => (mile / total) * width;
  const y = ft => height - 14 - ((ft - low) / (high - low)) * (height - 66);
  const ground = trip.stops.map((stop, index) => [x(marks[index]), y(stop.ft)]);
  const shape = points => `M0 ${height}L${points.map(point => point.map(value => value.toFixed(1)).join(' ')).join('L')}L${points.at(-1)[0].toFixed(1)} ${height}Z`;
  const now = spotAt(trip, marks, done);
  const past = [...ground.filter(point => point[0] < x(done)), [x(done), y(now.ft)]];
  const top = heights.indexOf(Math.max(...heights));
  const topX = x(marks[top]);
  const slope = (() => { const back = spotAt(trip, marks, Math.max(0, done - (total * 40) / width)); return (Math.atan2(y(now.ft) - y(back.ft), 40) * 180) / Math.PI; })();
  const nose = Math.min(width, Math.max(74, x(done)));
  svg.innerHTML = `<path class="hill" d="${shape(ground)}"/>${done > 0 ? `<path class="past" d="${shape(past)}"/>` : ''}
    <path class="tick" d="M${topX.toFixed(1)} ${(y(heights[top]) - 4).toFixed(1)}V${(y(heights[top]) - 16).toFixed(1)}"/>
    <text x="${Math.min(width, topX + 4).toFixed(1)}" y="${(y(heights[top]) - 20).toFixed(1)}" text-anchor="${topX > width * 0.6 ? 'end' : 'start'}">${esc(trip.stops[top].name)}, ${heights[top].toLocaleString('en-US')} ft</text>
    <g transform="translate(${nose.toFixed(1)} ${(y(now.ft) + 0.5).toFixed(1)}) rotate(${Math.max(-24, Math.min(24, slope)).toFixed(1)}) scale(.72) translate(-101 0)">${RIG}</g>`;
}
