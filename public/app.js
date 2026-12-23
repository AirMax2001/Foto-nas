const state = {
  view: 'photos',
  libraryId: 'all',
  folder: null,
  recursive: true,
  mediaFilter: 'all',
  mediaOrder: 'date',
  libraries: [],
  mediaItems: [],
  total: 0,
  offset: 0,
  grid: null,
  editingLibraryId: null,
  viewerIndex: -1,
  viewerScale: 1,
  viewerRotation: 0,
  viewerPanX: 0,
  viewerPanY: 0,
  collapsedDates: new Set(),
  scanPollTimer: null,
  scanTickerTimer: null,
  activeScanLibraryId: null,
  scanRun: null,
  scanElapsedBaseMs: 0,
  scanTickerStartedAt: null,
  loadingMore: false,
  loadingMoreSeq: null,
  navigationSeq: 0,
};

const elements = {
  sidebar: document.querySelector('#sidebar'),
  librarySelect: document.querySelector('#library-select'),
  folderTreeSection: document.querySelector('#folder-tree-section'),
  folderTree: document.querySelector('#folder-tree'),
  pageTitle: document.querySelector('#page-title'),
  pageSubtitle: document.querySelector('#page-subtitle'),
  recursiveControl: document.querySelector('#recursive-control'),
  recursiveToggle: document.querySelector('#recursive-toggle'),
  mediaFilter: document.querySelector('#media-filter'),
  mediaOrder: document.querySelector('#media-order'),
  content: document.querySelector('#content'),
  errorBanner: document.querySelector('#error-banner'),
  viewer: document.querySelector('#viewer'),
  viewerTitle: document.querySelector('#viewer-title'),
  viewerMedia: document.querySelector('#viewer-media'),
  scanProgress: document.querySelector('#scan-progress'),
  scanProgressTitle: document.querySelector('#scan-progress-title'),
  scanProgressPercent: document.querySelector('#scan-progress-percent'),
  scanProgressBar: document.querySelector('#scan-progress-bar'),
  scanProgressDetails: document.querySelector('#scan-progress-details'),
};

function readInitialState() {
  const params = new URLSearchParams(location.search);
  let saved = {};
  try {
    saved = JSON.parse(localStorage.getItem('foto-nas-state') || '{}');
  } catch {
    localStorage.removeItem('foto-nas-state');
  }
  state.view = params.get('view') || saved.view || 'photos';
  state.libraryId = params.get('library') || saved.libraryId || 'all';
  state.folder = params.get('folder') || saved.folder || null;
  state.recursive = params.get('recursive') !== 'false' && saved.recursive !== false;
  state.mediaFilter = 'all';
  state.mediaOrder = 'date';
  state.collapsedDates = new Set(Array.isArray(saved.collapsedDates) ? saved.collapsedDates : []);
  if (!['photos', 'folders', 'settings'].includes(state.view)) state.view = 'photos';
}

function syncUrl(replace = false) {
  const params = new URLSearchParams();
  params.set('view', state.view);
  params.set('library', state.libraryId);
  if (state.folder) params.set('folder', state.folder);
  params.set('recursive', String(state.recursive));
  params.set('type', state.mediaFilter);
  params.set('order', state.mediaOrder);
  localStorage.setItem('foto-nas-state', JSON.stringify({
    view: state.view,
    libraryId: state.libraryId,
    folder: state.folder,
    recursive: state.recursive,
    mediaFilter: state.mediaFilter,
    mediaOrder: state.mediaOrder,
    collapsedDates: [...state.collapsedDates],
  }));
  const url = `${location.pathname}?${params.toString()}`;
  history[replace ? 'replaceState' : 'pushState']({}, '', url);
}

async function api(path, options = {}) {
  const headers = options.body !== undefined
    ? { 'Content-Type': 'application/json', ...(options.headers || {}) }
    : { ...(options.headers || {}) };
  const response = await fetch(path, {
    ...options,
    headers,
  });
  if (!response.ok) {
    let message = `HTTP ${response.status}`;
    try {
      const body = await response.json();
      message = body.error || message;
    } catch {}
    throw new Error(message);
  }
  if (response.status === 204) return null;
  return response.json();
}

function showError(error) {
  elements.errorBanner.textContent = error instanceof Error ? error.message : String(error);
  elements.errorBanner.classList.remove('hidden');
}

function clearError() {
  elements.errorBanner.classList.add('hidden');
  elements.errorBanner.textContent = '';
}

async function loadLibraries(seq = state.navigationSeq) {
  try {
    state.libraries = await api('/api/libraries');
    if (seq !== state.navigationSeq) return;
    if (state.libraryId !== 'all' && !state.libraries.some((item) => String(item.id) === state.libraryId)) {
      state.libraryId = 'all';
    }
    renderSidebar();
  } catch (error) {
    if (seq !== state.navigationSeq) return;
    showError(error);
  }
}

function renderSidebar() {
  elements.librarySelect.innerHTML = '';
  const all = document.createElement('option');
  all.value = 'all';
  all.textContent = 'Tutte';
  elements.librarySelect.append(all);
  for (const library of state.libraries) {
    const option = document.createElement('option');
    option.value = String(library.id);
    option.textContent = library.name;
    elements.librarySelect.append(option);
  }
  elements.librarySelect.value = state.libraryId;
  elements.mediaFilter.value = state.mediaFilter;
  elements.mediaOrder.value = state.mediaOrder;
  document.querySelectorAll('.nav-item').forEach((button) => {
    button.classList.toggle('active', button.dataset.view === state.view);
  });
  elements.folderTreeSection.classList.toggle('hidden', state.view !== 'folders');
}

async function navigateTo(view, opts = {}) {
  if (!['photos', 'folders', 'settings'].includes(view)) return;
  state.navigationSeq += 1;
  const seq = state.navigationSeq;
  state.view = view;
  if (opts.history !== false) syncUrl(opts.replace === true);
  renderViewShell(view);
  renderSidebar();
  await loadView(seq);
}

function renderViewShell(view) {
  elements.recursiveControl.classList.toggle('hidden', view !== 'folders');
  elements.mediaFilter.closest('.select-control').classList.toggle('hidden', view === 'settings');
  elements.mediaOrder.closest('.select-control').classList.toggle('hidden', view === 'settings');
  if (view === 'photos') {
    elements.pageTitle.textContent = 'Foto';
    elements.pageSubtitle.textContent = 'Foto e video della libreria attiva';
  } else if (view === 'folders') {
    elements.pageTitle.textContent = 'Cartelle';
    elements.pageSubtitle.textContent = 'Esplora le directory della libreria attiva';
  } else {
    elements.pageTitle.textContent = 'Impostazioni';
    elements.pageSubtitle.textContent = 'Gestione librerie e scansioni';
  }
}

async function loadView(seq = state.navigationSeq) {
  if (seq !== state.navigationSeq) return;
  clearError();
  renderSidebar();
  syncScanProgress(seq);
  renderViewShell(state.view);
  if (state.view === 'photos') {
    await loadMedia(seq);
  } else if (state.view === 'folders') {
    await loadFolders(seq);
  } else {
    await renderSettings(seq);
  }
}

function selectedLibraryName() {
  if (state.libraryId === 'all') return 'Tutte';
  return state.libraries.find((item) => String(item.id) === state.libraryId)?.name || 'Libreria';
}

async function loadMedia(seq = state.navigationSeq) {
  if (seq !== state.navigationSeq) return;
  if (state.grid) {
    state.grid.resizeObserver.disconnect();
    state.grid.thumbnailObserver.disconnect();
  }
  state.mediaItems = [];
  state.offset = 0;
  state.total = 0;
  state.grid = null;
  elements.content.innerHTML = '<div class="empty">Caricamento…</div>';
  await loadMore(seq);
}

async function loadMore(seq = state.navigationSeq) {
  if (seq !== state.navigationSeq) return;
  if (state.loadingMore && state.loadingMoreSeq === seq) return;
  if (state.offset > 0 && state.offset >= state.total) return;
  state.loadingMore = true;
  state.loadingMoreSeq = seq;
  const params = new URLSearchParams({
    libraryId: state.libraryId,
    offset: String(state.offset),
    limit: '40',
    recursive: String(state.recursive),
    type: state.mediaFilter,
    order: state.mediaOrder,
  });
  if (state.view === 'folders' && state.folder) params.set('folder', state.folder);
  try {
    const result = await api(`/api/media?${params.toString()}`);
    if (seq !== state.navigationSeq) return;
    state.total = result.total;
    state.mediaItems.push(...result.items);
    state.offset += result.items.length;
    renderGrid();
  } catch (error) {
    if (seq !== state.navigationSeq) return;
    showError(error);
  } finally {
    if (state.loadingMoreSeq === seq) {
      state.loadingMore = false;
      state.loadingMoreSeq = null;
    }
  }
}

function renderGrid() {
  if (state.grid) {
    state.grid.items = state.mediaItems;
    state.grid.rebuild();
    return;
  }
  elements.content.innerHTML = '';
  if (state.mediaItems.length === 0) {
    elements.content.innerHTML = '<div class="empty">Nessun media trovato.<br>Configura una libreria e avvia la scansione.</div>';
    return;
  }
  const viewport = document.createElement('div');
  viewport.className = 'grid-viewport';
  const content = document.createElement('div');
  content.className = 'grid-content';
  viewport.append(content);
  elements.content.append(viewport);
  state.grid = new VirtualGrid(
    viewport,
    content,
    state.mediaItems,
    () => loadMore(state.navigationSeq),
    state.collapsedDates,
    (key) => toggleDateGroup(key),
  );
}

class VirtualGrid {
  constructor(viewport, content, items, loadMore, collapsedDates, toggleDate) {
    this.viewport = viewport;
    this.content = content;
    this.items = items;
    this.loadMore = loadMore;
    this.collapsedDates = collapsedDates;
    this.toggleDate = toggleDate;
    this.layout = [];
    this.resizeObserver = new ResizeObserver(() => this.rebuild());
    this.resizeObserver.observe(viewport);
    this.thumbnailObserver = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const image = entry.target.querySelector('img[data-thumbnail-src]');
        if (image?.dataset.thumbnailSrc) {
          image.src = image.dataset.thumbnailSrc;
          image.removeAttribute('data-thumbnail-src');
        }
        this.thumbnailObserver.unobserve(entry.target);
      }
    }, {
      root: viewport,
      rootMargin: '80px',
    });
    this.viewport.addEventListener('scroll', () => {
      requestAnimationFrame(() => this.renderVisible());
      if (this.viewport.scrollTop + this.viewport.clientHeight > this.viewport.scrollHeight - 500) {
        this.loadMore();
      }
    });
    this.rebuild();
  }

  rebuild() {
    const width = this.viewport.clientWidth;
    const gap = 12;
    const columns = Math.max(1, Math.floor((width + gap) / 192));
    const cardWidth = (width - gap * (columns - 1)) / columns;
    const cardHeight = cardWidth + 26;
    const rowHeight = cardHeight + gap;
    const groups = new Map();
    for (const item of this.items) {
      const date = item.exifAt || new Date(item.mtimeMs).toISOString();
      const label = new Date(date).toLocaleDateString('it-IT', { year: 'numeric', month: 'long', day: 'numeric' });
      const key = new Date(date).toISOString().slice(0, 10);
      if (!groups.has(key)) groups.set(key, { label, items: [] });
      groups.get(key).items.push(item);
    }
    let top = 0;
    this.layout = [];
    const closedGroups = [...groups.entries()].filter(([key]) => this.collapsedDates.has(key));
    const openGroups = [...groups.entries()].filter(([key]) => !this.collapsedDates.has(key));
    const closedCardWidth = Math.min(220, width);
    const closedGap = 10;
    const closedColumns = Math.max(1, Math.floor((width + closedGap) / (closedCardWidth + closedGap)));
    closedGroups.forEach(([key, group], index) => {
      const column = index % closedColumns;
      const row = Math.floor(index / closedColumns);
      this.layout.push({
        type: 'closed',
        key,
        label: group.label,
        count: group.items.length,
        top: row * 54,
        bottom: row * 54 + 44,
        left: column * (closedCardWidth + closedGap),
        width: closedCardWidth,
        height: 44,
      });
    });
    if (closedGroups.length > 0) {
      top = Math.ceil(closedGroups.length / closedColumns) * 54;
    }
    for (const [key, group] of openGroups) {
      const groupItems = group.items;
      this.layout.push({ type: 'header', key, top, bottom: top + 40, label: group.label });
      top += 40;
      groupItems.forEach((item, index) => {
        const column = index % columns;
        const row = Math.floor(index / columns);
        this.layout.push({
          type: 'item',
          top: top + row * rowHeight,
          bottom: top + row * rowHeight + cardHeight,
          left: column * (cardWidth + gap),
          width: cardWidth,
          height: cardHeight,
          item,
        });
      });
      top += Math.ceil(groupItems.length / columns) * rowHeight;
    }
    this.content.style.height = `${top}px`;
    this.renderVisible();
  }

  renderVisible() {
    this.thumbnailObserver.disconnect();
    const top = this.viewport.scrollTop - 300;
    const bottom = this.viewport.scrollTop + this.viewport.clientHeight + 300;
    const visible = this.layout.filter((entry) => entry.bottom >= top && entry.top <= bottom);
    this.content.replaceChildren();
    for (const entry of visible) {
      if (entry.type === 'header') {
        const header = document.createElement('button');
        header.className = 'date-header';
        header.style.top = `${entry.top}px`;
        header.style.width = '100%';
        header.setAttribute('aria-expanded', 'true');
        header.textContent = `▾ ${entry.label}`;
        header.addEventListener('click', () => this.toggleDate(entry.key));
        this.content.append(header);
      } else if (entry.type === 'closed') {
        const header = document.createElement('button');
        header.className = 'date-header closed';
        header.style.top = `${entry.top}px`;
        header.style.left = `${entry.left}px`;
        header.style.width = `${entry.width}px`;
        header.style.height = `${entry.height}px`;
        header.setAttribute('aria-expanded', 'false');
        header.textContent = `▸ ${entry.label} (${entry.count})`;
        header.addEventListener('click', () => this.toggleDate(entry.key));
        this.content.append(header);
      } else {
        const card = createMediaCard(entry.item, this.thumbnailObserver);
        card.style.left = `${entry.left}px`;
        card.style.top = `${entry.top}px`;
        card.style.width = `${entry.width}px`;
        card.style.height = `${entry.height}px`;
        this.content.append(card);
      }

    }
  }
}

function toggleDateGroup(key) {
  if (state.collapsedDates.has(key)) state.collapsedDates.delete(key);
  else state.collapsedDates.add(key);
  let saved = {};
  try {
    saved = JSON.parse(localStorage.getItem('foto-nas-state') || '{}');
  } catch {
    saved = {};
  }
  saved.collapsedDates = [...state.collapsedDates];
  localStorage.setItem('foto-nas-state', JSON.stringify(saved));
  state.grid?.rebuild();
}

function createMediaCard(item, thumbnailObserver) {
  const card = document.createElement('button');
  card.className = 'media-card';
  card.title = item.path;
  card.addEventListener('click', () => openViewer(item.id));
  const fallback = document.createElement('div');
  fallback.className = 'fallback';
  fallback.textContent = item.type === 'video' ? '▶ Video' : 'Media';
  card.append(fallback);
  const image = document.createElement('img');
  image.loading = 'lazy';
  image.decoding = 'async';
  image.fetchPriority = 'low';
  image.alt = item.path;
  image.dataset.thumbnailSrc = `/api/media/${item.id}/thumbnail`;
  image.addEventListener('error', () => image.remove());
  card.prepend(image);
  thumbnailObserver.observe(card);
  if (item.type === 'video') {
    const badge = document.createElement('span');
    badge.className = 'video-badge';
    badge.textContent = '▶';
    card.append(badge);
  }
  if (item.error) {
    const error = document.createElement('span');
    error.className = 'media-error';
    error.textContent = 'Errore';
    error.title = item.error;
    card.append(error);
  }
  const caption = document.createElement('div');
  caption.className = 'caption';
  caption.textContent = item.path.split('/').pop() || item.path;
  card.append(caption);
  return card;
}

async function loadFolders(seq = state.navigationSeq) {
  const params = new URLSearchParams({ recursive: String(state.recursive) });
  const path = state.libraryId === 'all'
    ? `/api/folders?${params.toString()}`
    : `/api/libraries/${state.libraryId}/folders?${params.toString()}`;
  try {
    const directories = await api(path);
    if (seq !== state.navigationSeq) return;
    renderFolderTree(directories);
    if (directories.length === 0) {
      state.folder = null;
      syncUrl();
    } else if (!directories.some((directory) => directory.path === state.folder)) {
      state.folder = directories[0].path;
      syncUrl();
    }
    await loadMedia(seq);
  } catch (error) {
    showError(error);
  }
}

function renderFolderTree(directories) {
  elements.folderTree.innerHTML = '';
  const visibleDirectories = directories.filter((directory) =>
    (directory.recursiveCount ?? directory.count ?? 0) > 0,
  );
  if (visibleDirectories.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'folder-empty';
    empty.textContent = 'Nessuna cartella con media.';
    elements.folderTree.append(empty);
    return;
  }
  const nodes = new Map();
  const roots = [];
  for (const directory of visibleDirectories) {
    nodes.set(directory.path, { ...directory, children: [] });
  }
  for (const directory of visibleDirectories) {
    const node = nodes.get(directory.path);
    const parentPath = directory.path.includes('/') ? directory.path.slice(0, directory.path.lastIndexOf('/')) : '';
    const parent = nodes.get(parentPath);
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  const appendNode = (node, container) => {
    const wrapper = document.createElement('div');
    wrapper.className = 'folder-node';
    const button = document.createElement('button');
    button.className = 'folder-button';
    button.textContent = `${node.name} (${node.count})`;
    button.classList.toggle('active', state.folder === node.path);
    button.addEventListener('click', () => {
      state.folder = node.path;
      navigateTo(state.view);
    });
    wrapper.append(button);
    for (const child of node.children) appendNode(child, wrapper);
    container.append(wrapper);
  };
  for (const root of roots) appendNode(root, elements.folderTree);
}

async function renderSettings(seq = state.navigationSeq) {
  await loadLibraries(seq);
  if (seq !== state.navigationSeq) return;
  elements.content.innerHTML = '';
  const settings = document.createElement('div');
  settings.className = 'settings';
  const formPanel = document.createElement('div');
  formPanel.className = 'panel';
  formPanel.innerHTML = `
    <h2 id="form-title">Nuova libreria</h2>
    <form id="library-form">
      <div class="field"><label>Nome custom</label><input class="input" name="name" required maxlength="100"></div>
      <div class="field"><label>Path relativi alla root media, uno per riga (es. discoDVecchio o /discoDVecchio)</label><textarea class="textarea" name="paths" required></textarea></div>
      <div class="form-actions"><button class="button" type="submit">Salva</button><button id="cancel-edit" class="button" type="button">Annulla</button></div>
    </form>`;
  const listPanel = document.createElement('div');
  listPanel.className = 'panel';
  listPanel.innerHTML = '<h2>Librerie configurate</h2><div id="library-list" class="library-list"></div>';
  settings.append(formPanel, listPanel);
  elements.content.append(settings);
  const form = document.querySelector('#library-form');
  form.addEventListener('submit', saveLibrary);
  document.querySelector('#cancel-edit').addEventListener('click', resetLibraryForm);
  renderLibraryList();
}

function renderLibraryList() {
  const list = document.querySelector('#library-list');
  list.innerHTML = '';
  if (state.libraries.length === 0) {
    list.innerHTML = '<p class="empty">Nessuna libreria.</p>';
    return;
  }
  for (const library of state.libraries) {
    const row = document.createElement('div');
    row.className = 'library-row';
    const status = library.scanStatus || 'mai scansionata';
    const statusClass = library.scanStatus === 'failed' || library.scanStatus === 'completed_with_errors'
      ? 'status-error' : 'status-ok';
    row.innerHTML = `
      <h3>${escapeHtml(library.name)}</h3>
      <p>${library.paths.map(escapeHtml).join(' · ')}</p>
      <p class="${statusClass}">Scansione: ${escapeHtml(status)}</p>
      ${library.scanError ? `<p class="status-error">${escapeHtml(library.scanError)}</p>` : ''}`;
    const actions = document.createElement('div');
    actions.className = 'library-row-actions';
    actions.innerHTML = '<button class="button" data-action="edit">Modifica</button><button class="button" data-action="scan">Scansiona</button><button class="button" data-action="delete">Elimina</button>';
    actions.querySelector('[data-action="edit"]').addEventListener('click', () => editLibrary(library));
    actions.querySelector('[data-action="scan"]').addEventListener('click', () => scanLibrary(library.id));
    actions.querySelector('[data-action="delete"]').addEventListener('click', () => deleteLibrary(library.id));
    row.append(actions);
    list.append(row);
  }
}

async function saveLibrary(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const data = new FormData(form);
  const body = {
    name: String(data.get('name')).trim(),
    paths: String(data.get('paths')).split(/\r?\n/).map((item) => item.trim()).filter(Boolean),
  };
  const seq = state.navigationSeq;
  try {
    if (state.editingLibraryId) {
      await api(`/api/libraries/${state.editingLibraryId}`, { method: 'PUT', body: JSON.stringify(body) });
    } else {
      await api('/api/libraries', { method: 'POST', body: JSON.stringify(body) });
    }
    resetLibraryForm();
    await renderSettings(seq);
  } catch (error) {
    showError(error);
  }
}

function editLibrary(library) {
  state.editingLibraryId = library.id;
  document.querySelector('#form-title').textContent = 'Modifica libreria';
  const form = document.querySelector('#library-form');
  form.elements.name.value = library.name;
  form.elements.paths.value = library.paths.join('\n');
}

function resetLibraryForm() {
  state.editingLibraryId = null;
  const form = document.querySelector('#library-form');
  if (form) form.reset();
  const title = document.querySelector('#form-title');
  if (title) title.textContent = 'Nuova libreria';
}

async function scanLibrary(id) {
  try {
    await api(`/api/libraries/${id}/scan`, { method: 'POST' });
    startScanProgressPolling(id);
  } catch (error) {
    showError(error);
  }
}

function startScanProgressPolling(libraryId) {
  stopScanProgressPolling();
  state.activeScanLibraryId = libraryId;
  pollScanProgress();
}

async function pollScanProgress() {
  if (state.activeScanLibraryId === null) return;
  try {
    const run = await api(`/api/libraries/${state.activeScanLibraryId}/scan/status`);
    updateScanProgress(run);
    if (run.status === 'scheduled' || run.status === 'running') {
      state.scanPollTimer = setTimeout(pollScanProgress, 1000);
    } else {
      stopScanProgressPolling();
      if (state.view === 'settings') await renderSettings(state.navigationSeq);
    }
  } catch (error) {
    showError(error);
    stopScanProgressPolling();
  }
}

async function syncScanProgress(seq = state.navigationSeq) {
  if (seq !== state.navigationSeq) return;
  if (state.libraryId === 'all') {
    stopScanProgressPolling();
    elements.scanProgress.classList.add('hidden');
    return;
  }
  const libraryId = Number(state.libraryId);
  if (!Number.isInteger(libraryId)) return;
  try {
    const run = await api(`/api/libraries/${libraryId}/scan/status`);
    if (seq !== state.navigationSeq) return;
    updateScanProgress(run);
    if (run.status === 'scheduled' || run.status === 'running') {
      startScanProgressPolling(libraryId);
    } else {
      stopScanProgressPolling();
    }
  } catch (error) {
    if (seq !== state.navigationSeq) return;
    if (error instanceof Error && error.message === 'No scan run found') {
      stopScanProgressPolling();
      elements.scanProgress.classList.add('hidden');
    } else {
      showError(error);
    }
  }
}

function updateScanProgress(run) {
  state.scanRun = run;
  state.scanElapsedBaseMs = run.elapsedMs;
  state.scanTickerStartedAt = Date.now();
  elements.scanProgress.classList.remove('hidden');
  if (run.status === 'scheduled' || run.status === 'running') {
    startScanProgressTicker();
  } else {
    stopScanProgressPolling();
  }
  renderScanProgress();
}

function renderScanProgress() {
  const run = state.scanRun;
  if (!run) return;
  const library = state.libraries.find((item) => item.id === run.libraryId);
  elements.scanProgressTitle.textContent = `Scansione ${library?.name || ''}`.trim();
  elements.scanProgressPercent.textContent = `${run.percent}%`;
  elements.scanProgressBar.value = run.percent;
  const active = run.status === 'scheduled' || run.status === 'running';
  const elapsedMs = active && Number.isFinite(state.scanTickerStartedAt)
    ? state.scanElapsedBaseMs + Math.max(0, Date.now() - state.scanTickerStartedAt)
    : run.elapsedMs;
  const count = run.phase === 'enumerating'
    ? `Enumerazione${run.total > 0 ? ` · ${run.total} file trovati` : ''}`
    : run.total > 0
      ? `${run.processed}/${run.total} elaborati`
      : 'Preparazione elenco';
  const elapsed = `Trascorso ${formatDuration(elapsedMs)}`;
  const eta = active
    ? run.etaMs === null
      ? 'Calcolo ETA...'
      : `Mancano ${formatDuration(run.etaMs)}`
    : `Completata in ${formatDuration(run.elapsedMs)}`;
  const rate = run.ratePerSec > 0 ? ` · ${run.ratePerSec.toFixed(1)} file/s` : '';
  elements.scanProgressDetails.textContent = `${count} · ${elapsed} · ${eta}${rate}`;
}

function startScanProgressTicker() {
  if (state.scanTickerTimer) clearInterval(state.scanTickerTimer);
  state.scanTickerTimer = setInterval(renderScanProgress, 1000);
}

function stopScanProgressPolling() {
  if (state.scanPollTimer) clearTimeout(state.scanPollTimer);
  if (state.scanTickerTimer) clearInterval(state.scanTickerTimer);
  state.scanPollTimer = null;
  state.scanTickerTimer = null;
}

function formatDuration(milliseconds) {
  const seconds = Math.max(0, Math.round(milliseconds / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const remaining = seconds % 60;
  return `${minutes}m ${remaining}s`;
}

async function deleteLibrary(id) {
  if (!confirm('Eliminare questa libreria?')) return;
  try {
    await api(`/api/libraries/${id}`, { method: 'DELETE' });
    if (state.libraryId === String(id)) state.libraryId = 'all';
    syncUrl();
    await renderSettings();
  } catch (error) {
    showError(error);
  }
}

function openViewer(id) {
  state.viewerIndex = state.mediaItems.findIndex((item) => item.id === id);
  if (state.viewerIndex < 0) return;
  showViewerMedia(state.mediaItems[state.viewerIndex]);
  elements.viewer.showModal();
}

function showViewerMedia(item) {
  state.viewerScale = 1;
  state.viewerRotation = 0;
  state.viewerPanX = 0;
  state.viewerPanY = 0;
  elements.viewerTitle.textContent = item.path;
  elements.viewerMedia.innerHTML = '';
  if (item.type === 'video') {
    const video = document.createElement('video');
    video.src = `/api/media/${item.id}/original`;
    video.controls = true;
    video.autoplay = false;
    video.playsInline = true;
    elements.viewerMedia.append(video);
  } else {
    const image = document.createElement('img');
    image.src = `/api/media/${item.id}/original`;
    image.alt = item.path;
    image.addEventListener('wheel', onViewerWheel, { passive: false });
    image.addEventListener('pointerdown', onViewerPointerDown);
    image.addEventListener('pointermove', onViewerPointerMove);
    image.addEventListener('pointerup', onViewerPointerUp);
    elements.viewerMedia.append(image);
    updateViewerTransform();
  }
}

function updateViewerTransform() {
  const image = elements.viewerMedia.querySelector('img');
  if (!image) return;
  image.style.transform = `translate(${state.viewerPanX}px, ${state.viewerPanY}px) rotate(${state.viewerRotation}deg) scale(${state.viewerScale})`;
}

function onViewerWheel(event) {
  event.preventDefault();
  state.viewerScale = Math.min(8, Math.max(.5, state.viewerScale + (event.deltaY < 0 ? .15 : -.15)));
  updateViewerTransform();
}

let drag = null;
function onViewerPointerDown(event) {
  drag = { x: event.clientX, y: event.clientY, panX: state.viewerPanX, panY: state.viewerPanY };
  event.currentTarget.setPointerCapture(event.pointerId);
}
function onViewerPointerMove(event) {
  if (!drag) return;
  state.viewerPanX = drag.panX + event.clientX - drag.x;
  state.viewerPanY = drag.panY + event.clientY - drag.y;
  updateViewerTransform();
}
function onViewerPointerUp() {
  drag = null;
}

function navigateViewer(direction) {
  const next = state.viewerIndex + direction;
  if (next < 0 || next >= state.mediaItems.length) return;
  state.viewerIndex = next;
  showViewerMedia(state.mediaItems[next]);
}

function handleViewerKey(event) {
  if (!elements.viewer.open) return;
  if (event.key === 'Escape') elements.viewer.close();
  if (event.key === 'ArrowLeft') navigateViewer(-1);
  if (event.key === 'ArrowRight') navigateViewer(1);
  if (event.key.toLowerCase() === 'r') {
    state.viewerRotation = (state.viewerRotation + 90) % 360;
    updateViewerTransform();
  }
  if (event.key === '+' || event.key === '=') {
    state.viewerScale = Math.min(8, state.viewerScale + .2);
    updateViewerTransform();
  }
  if (event.key === '-') {
    state.viewerScale = Math.max(.5, state.viewerScale - .2);
    updateViewerTransform();
  }
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;',
  })[char]);
}

document.querySelectorAll('.nav-item').forEach((button) => {
  button.addEventListener('click', () => navigateTo(button.dataset.view));
});
elements.librarySelect.addEventListener('change', () => {
  state.libraryId = elements.librarySelect.value;
  state.folder = null;
  navigateTo(state.view);
});
elements.recursiveToggle.addEventListener('change', () => {
  state.recursive = elements.recursiveToggle.checked;
  navigateTo(state.view);
});
elements.mediaFilter.addEventListener('change', () => {
  state.mediaFilter = elements.mediaFilter.value;
  navigateTo(state.view);
});
elements.mediaOrder.addEventListener('change', () => {
  state.mediaOrder = elements.mediaOrder.value;
  navigateTo(state.view);
});
document.querySelector('#refresh-button').addEventListener('click', () => navigateTo(state.view, { history: false }));
document.querySelector('#collapse-sidebar').addEventListener('click', () => {
  document.body.classList.toggle('sidebar-collapsed');
  localStorage.setItem('foto-nas-sidebar', document.body.classList.contains('sidebar-collapsed') ? 'collapsed' : 'expanded');
});
document.querySelector('#viewer-close').addEventListener('click', () => elements.viewer.close());
document.querySelector('#viewer-prev').addEventListener('click', () => navigateViewer(-1));
document.querySelector('#viewer-next').addEventListener('click', () => navigateViewer(1));
document.querySelector('#viewer-rotate').addEventListener('click', () => {
  state.viewerRotation = (state.viewerRotation + 90) % 360;
  updateViewerTransform();
});
document.querySelector('#viewer-fullscreen').addEventListener('click', () => {
  if (document.fullscreenElement) document.exitFullscreen();
  else elements.viewer.requestFullscreen();
});
document.addEventListener('keydown', handleViewerKey);
window.addEventListener('popstate', () => {
  readInitialState();
  syncUrl(true);
  navigateTo(state.view, { history: false });
});

readInitialState();
syncUrl(true);
if (localStorage.getItem('foto-nas-sidebar') === 'collapsed') document.body.classList.add('sidebar-collapsed');
await loadLibraries();
await navigateTo(state.view, { history: false });
