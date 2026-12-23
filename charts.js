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
