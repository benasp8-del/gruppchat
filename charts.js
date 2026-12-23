export function activityChart(points, label, valueKey = 'count') {
  const host = document.createElement('section');
  if (!points?.length || !points.some(point => Number(point[valueKey]) > 0)) {
    host.textContent = 'Ingen registrerad aktivitet under perioden.';
    return host;
  }
  const output = document.createElement('p');
  output.className = 'hint';
  output.setAttribute('aria-live', 'polite');
  output.textContent = label;
  const series = document.createElement('div');
  series.className = 'gc21-chart';
  const max = Math.max(1, ...points.map(point => Number(point[valueKey]) || 0));
  for (const point of points) {
    const value = Number(point[valueKey]) || 0;
    const bar = document.createElement('button');
    bar.type = 'button';
    bar.className = 'gc21-chart-bar';
    bar.style.setProperty('--value', `${value / max * 100}%`);
    const exact = `${point.date} · ${value.toLocaleString('sv-SE')} ${label.toLocaleLowerCase('sv-SE')}`;
    bar.title = exact;
    bar.setAttribute('aria-label', exact);
    const select = () => { output.textContent = exact; };
    for (const event of ['focus', 'pointerenter', 'click']) bar.addEventListener(event, select);
    series.append(bar);
  }
  const dates = document.createElement('p');
  dates.className = 'hint';
  dates.textContent = `${points[0].date} – ${points.at(-1).date} (UTC)`;
  host.append(series, output, dates);
  return host;
}

const stockholm = 'Europe/Stockholm';
const swedishNumber = new Intl.NumberFormat('sv-SE');
const swedishAverage = new Intl.NumberFormat('sv-SE', { maximumFractionDigits: 1 });
const inStockholm = options => new Intl.DateTimeFormat('sv-SE', { timeZone: stockholm, ...options });

export function messageLineChart(buckets, period) {
  const points = buckets.map(({ at, count }) => ({ date: new Date(at), value: Number(count) }));
  const hourly = period === '1d';
  const monthly = period === '12m';
  const tick = inStockholm(hourly ? { hour: '2-digit', minute: '2-digit' } :
    monthly ? { month: 'short' } : { day: 'numeric', month: 'short' });
  const detail = inStockholm(hourly ? { year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit',
    minute: '2-digit', timeZoneName: 'shortOffset' } : monthly ? { year: 'numeric', month: 'long' } :
    { year: 'numeric', month: 'long', day: 'numeric' });
  const host = document.createElement('div');
  host.className = 'gc211-message-chart';
  const total = points.reduce((sum, point) => sum + point.value, 0);
  const summary = document.createElement('p');
  summary.className = 'gc211-message-summary';
  const unit = hourly ? 'timme' : monthly ? 'månad' : 'dag';
  summary.textContent = `Totalt ${swedishNumber.format(total)} · Genomsnitt ${swedishAverage.format(total / (points.length || 1))} per ${unit}`;
  host.append(summary);
  if (!points.length) return host;

  const axis = document.createElement('p');
  axis.className = 'hint gc211-chart-axis';
  axis.textContent = 'Antal meddelanden · Europe/Stockholm';
  const plot = document.createElement('div');
  plot.className = 'gc211-chart-plot';
  const canvas = document.createElement('canvas');
  canvas.tabIndex = 0;
  canvas.setAttribute('role', 'slider');
  canvas.setAttribute('aria-label', 'Meddelanden per ' + unit);
  canvas.setAttribute('aria-valuemin', '1');
  canvas.setAttribute('aria-valuemax', String(points.length));
  const tooltip = document.createElement('div');
  tooltip.className = 'gc211-chart-tooltip';
  tooltip.setAttribute('aria-hidden', 'true');
  tooltip.hidden = true;
  plot.append(canvas, tooltip);
  host.append(axis, plot);

  const ctx = canvas.getContext('2d');
  const peak = Math.max(1, ...points.map(point => point.value));
  const magnitude = 10 ** Math.floor(Math.log10(Math.max(1, peak / 4)));
  const step = ([1, 2, 5, 10].find(n => n * magnitude >= peak / 4)) * magnitude;
  const divisions = Math.ceil(peak / step);
  const ceiling = divisions * step;
  let selected = -1;
  let xPositions = [];
  function draw() {
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (!width || !height) return;
    const scale = window.devicePixelRatio || 1;
    const pixelWidth = Math.round(width * scale);
    const pixelHeight = Math.round(height * scale);
    if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
    if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.lineWidth = 1;
    ctx.font = '12px system-ui, sans-serif';
    const left = Math.ceil(ctx.measureText(swedishNumber.format(ceiling)).width) + 10;
    const right = width - 25;
    const top = 14;
    const bottom = height - 31;
    const y = value => bottom - value / ceiling * (bottom - top);
    xPositions = points.map((_, i) => points.length === 1 ? (left + right) / 2 :
      left + i / (points.length - 1) * (right - left));

    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let i = 0; i <= divisions; i++) {
      ctx.strokeStyle = '#343048';
      ctx.fillStyle = '#c9c4d8';
      ctx.beginPath();
      ctx.moveTo(left, y(i * step));
      ctx.lineTo(right, y(i * step));
      ctx.stroke();
      ctx.fillText(swedishNumber.format(i * step), left - 6, y(i * step));
    }
    const trace = () => {
      ctx.beginPath();
      points.forEach((point, i) => ctx.lineTo(xPositions[i], y(point.value)));
    };
    trace();
    ctx.lineTo(xPositions.at(-1), bottom);
    ctx.lineTo(xPositions[0], bottom);
    ctx.closePath();
    ctx.fillStyle = '#aa7cff28';
    ctx.fill();
    trace();
    ctx.strokeStyle = '#b993ff';
    ctx.lineWidth = 2.5;
    ctx.stroke();
    if (points.length === 1) {
      ctx.beginPath();
      ctx.arc(xPositions[0], y(points[0].value), 3, 0, Math.PI * 2);
      ctx.fillStyle = '#b993ff';
      ctx.fill();
    }

    ctx.fillStyle = '#c9c4d8';
    ctx.textAlign = 'center';
    const labels = Math.min(points.length, Math.max(2, Math.floor((right - left) / 63) + 1));
    for (let i = 0; i < labels; i++) {
      const index = labels === 1 ? 0 : Math.round(i * (points.length - 1) / (labels - 1));
      const label = tick.format(points[index].date);
      const half = ctx.measureText(label).width / 2;
      ctx.fillText(label, Math.max(half, Math.min(width - half, xPositions[index])), height - 13);
    }

    if (selected < 0) return;
    const x = xPositions[selected];
    ctx.lineWidth = 1;
    ctx.strokeStyle = '#b993ff80';
    ctx.beginPath();
    ctx.moveTo(x, top);
    ctx.lineTo(x, bottom);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(x, y(points[selected].value), 5, 0, Math.PI * 2);
    ctx.fillStyle = '#d9c2ff';
    ctx.fill();
    tooltip.style.left = `${Math.max(tooltip.offsetWidth / 2, Math.min(width - tooltip.offsetWidth / 2, x))}px`;
    tooltip.style.top = `${y(points[selected].value) < 70 ? y(points[selected].value) + 12 : y(points[selected].value) - tooltip.offsetHeight - 10}px`;
  }
  function select(index, show = true) {
    selected = show ? index : -1;
    const point = points[index];
    const text = `${detail.format(point.date)} · ${swedishNumber.format(point.value)} meddelanden`;
    canvas.setAttribute('aria-valuenow', String(index + 1));
    canvas.setAttribute('aria-valuetext', text);
    tooltip.textContent = text;
    tooltip.hidden = !show;
    draw();
  }
  function pointer(event) {
    const x = event.clientX - canvas.getBoundingClientRect().left;
    const index = xPositions.reduce((closest, position, i) =>
      Math.abs(position - x) < Math.abs(xPositions[closest] - x) ? i : closest, 0);
    if (index !== selected) select(index);
  }
  canvas.addEventListener('pointermove', pointer);
  canvas.addEventListener('pointerdown', pointer);
  function hide() { select(Math.max(0, selected), false); }
  canvas.addEventListener('pointerleave', event => { if (event.pointerType === 'mouse') hide(); });
  canvas.addEventListener('pointercancel', hide);
  canvas.addEventListener('focus', () => select(Math.max(0, selected)));
  canvas.addEventListener('blur', hide);
  canvas.addEventListener('keydown', event => {
    const current = Math.max(0, selected);
    const index = { ArrowLeft: current - 1, ArrowDown: current - 1, ArrowRight: current + 1,
      ArrowUp: current + 1, Home: 0, End: points.length - 1 }[event.key];
    if (index === undefined) return;
    event.preventDefault();
    select(Math.max(0, Math.min(points.length - 1, index)));
  });
  const observer = new ResizeObserver(() => {
    if (canvas.isConnected) draw();
    else observer.disconnect();
  });
  observer.observe(canvas);
  select(0, false);
  return host;
}
