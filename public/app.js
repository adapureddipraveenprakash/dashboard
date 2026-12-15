const $ = (selector) => document.querySelector(selector);
const fmt = new Intl.NumberFormat('en-IN');
let deleting = null;
let requestTimer;
let toastTimer;

function toast(message, type = 'success') {
  const el = $('#toast');
  el.textContent = message;
  el.className = `toast show ${type}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.className = 'toast', 3200);
}

async function api(url, options = {}) {
  const response = await fetch(url, options);
  if (response.status === 204) return null;
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Request failed.');
  return data;
}

function initials(member) {
  return `${member.firstName?.[0] || ''}${member.lastName?.[0] || ''}`.toUpperCase();
}

function renderRows(items) {
  const body = $('#member-rows');
  if (!items.length) {
    body.innerHTML = '<tr><td colspan="7" class="empty">No members match these filters.</td></tr>';
    return;
  }
  body.innerHTML = items.map(member => `<tr>
    <td><div class="member-cell"><span class="member-avatar">${initials(member)}</span><div><div class="member-name">${escapeHtml(member.fullName || `${member.firstName} ${member.lastName}`)}</div><div class="member-id">Member · PALMS directory</div></div></div></td>
    <td><span class="chapter-pill">${escapeHtml(member.chapter)}</span></td>
    <td class="metric metric-rgo">${fmt.format(member.rgo || 0)}</td><td class="metric metric-rri">${fmt.format(member.rri || 0)}</td>
    <td class="metric">${fmt.format(member.oneToOne || 0)}</td><td class="tyfcb">₹${fmt.format(member.tyfcb || 0)}</td>
    <td class="actions-cell"><button class="row-menu" data-delete="${member._id}" title="Delete ${escapeHtml(member.fullName || member.firstName)}">···</button></td></tr>`).join('');
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
}

function refillSelect(select, values, label) {
  const current = select.value;
  select.innerHTML = `<option value="">${label}</option>` + values.map(value => `<option value="${escapeHtml(value)}">${escapeHtml(value)}</option>`).join('');
  if (values.includes(current)) select.value = current;
}

async function loadMembers() {
  const params = new URLSearchParams({ search: $('#search').value, chapter: $('#chapter-filter').value, rgo: $('#rgo-filter').value, rri: $('#rri-filter').value });
  try {
    const data = await api(`/api/members?${params}`);
    $('#db-status').textContent = 'MongoDB connected';
    renderRows(data.members);
    $('#results-note').textContent = `${fmt.format(data.count)} ${data.count === 1 ? 'member' : 'members'} found`;
    $('#footer-count').textContent = `Showing ${data.members.length ? 1 : 0}–${data.members.length} of ${fmt.format(data.count)} members`;
    $('#total-count').textContent = fmt.format(data.total);
    $('#rgo-total').textContent = fmt.format(data.rgoTotal);
    $('#rri-total').textContent = fmt.format(data.rriTotal);
    refillSelect($('#chapter-filter'), data.chapters, 'All chapters');
    refillSelect($('#rgo-filter'), data.rgoValues, 'Any');
    refillSelect($('#rri-filter'), data.rriValues, 'Any');
    $('#chapter-count').textContent = fmt.format(data.chapters.length);
  } catch (error) {
    $('#db-status').textContent = 'Database unavailable';
    $('#member-rows').innerHTML = '<tr><td colspan="7" class="empty">Could not reach MongoDB. Start MongoDB and refresh this page.</td></tr>';
    $('#results-note').textContent = 'Database connection required';
    $('#footer-count').textContent = '—';
    toast(error.message, 'error');
  }
}

function scheduleLoad() {
  clearTimeout(requestTimer);
  requestTimer = setTimeout(loadMembers, 160);
}

function openDialog(id) { $(`#${id}`).showModal(); }
function closeDialog(id) { $(`#${id}`).close(); }

$('#add-open').addEventListener('click', () => openDialog('member-dialog'));
$('#import-open').addEventListener('click', () => openDialog('import-dialog'));
document.querySelectorAll('[data-close]').forEach(button => button.addEventListener('click', () => closeDialog(button.dataset.close)));
$('#refresh').addEventListener('click', loadMembers);
$('#search').addEventListener('input', scheduleLoad);
$('#chapter-filter').addEventListener('change', loadMembers);
$('#rgo-filter').addEventListener('change', loadMembers);
$('#rri-filter').addEventListener('change', loadMembers);
$('#clear-filters').addEventListener('click', () => {
  $('#search').value = '';
  $('#chapter-filter').value = '';
  $('#rgo-filter').value = '';
  $('#rri-filter').value = '';
  loadMembers();
});

$('#member-form').addEventListener('submit', async event => {
  event.preventDefault();
  const formData = new FormData(event.currentTarget);
  const record = Object.fromEntries(formData.entries());
  try {
    await api('/api/members', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(record) });
    closeDialog('member-dialog');
    event.currentTarget.reset();
    toast('Member added to the directory.');
    await loadMembers();
  } catch (error) { toast(error.message, 'error'); }
});

$('#workbook').addEventListener('change', event => {
  const file = event.target.files[0];
  $('#file-label').textContent = file ? file.name : 'Choose an Excel workbook';
});

$('#import-form').addEventListener('submit', async event => {
  event.preventDefault();
  const submit = event.currentTarget.querySelector('[type="submit"]');
  submit.disabled = true;
  submit.textContent = 'Importing…';
  try {
    const result = await api('/api/import', { method: 'POST', body: new FormData(event.currentTarget) });
    closeDialog('import-dialog');
    event.currentTarget.reset();
    $('#file-label').textContent = 'Choose an Excel workbook';
    toast(`${result.imported} members synced · ${result.added} added, ${result.updated} updated.`);
    await loadMembers();
  } catch (error) { toast(error.message, 'error'); }
  finally { submit.disabled = false; submit.textContent = 'Import members'; }
});

$('#member-rows').addEventListener('click', event => {
  const button = event.target.closest('[data-delete]');
  if (!button) return;
  deleting = button.dataset.delete;
  const row = button.closest('tr');
  $('#delete-copy').textContent = `Remove ${row.querySelector('.member-name').textContent} from the directory?`;
  openDialog('delete-dialog');
});

$('#delete-confirm').addEventListener('click', async () => {
  if (!deleting) return;
  try {
    await api(`/api/members/${deleting}`, { method: 'DELETE' });
    closeDialog('delete-dialog');
    deleting = null;
    toast('Member deleted from the directory.');
    await loadMembers();
  } catch (error) { toast(error.message, 'error'); }
});

document.addEventListener('keydown', event => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    $('#search').focus();
  }
});

loadMembers();

const liveUpdates = new EventSource('/api/events');
liveUpdates.addEventListener('connected', () => { $('#db-status').textContent = 'MongoDB · live'; });
liveUpdates.addEventListener('members-changed', () => loadMembers());
liveUpdates.addEventListener('database-error', () => { $('#db-status').textContent = 'MongoDB reconnecting'; });
liveUpdates.onerror = () => { $('#db-status').textContent = 'Live sync reconnecting'; };
