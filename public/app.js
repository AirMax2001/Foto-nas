const state = {
  view: 'photos',
  libraryId: 'all',
  folder: null,
  recursive: true,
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
  content: document.querySelector('#content'),
  errorBanner: document.querySelector('#error-banner'),
  viewer: document.querySelector('#viewer'),
  viewerTitle: document.querySelector('#viewer-title'),
  viewerMedia: document.querySelector('#viewer-media'),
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
  if (!['photos', 'folders', 'settings'].includes(state.view)) state.view = 'photos';
}

function syncUrl(replace = false) {
  const params = new URLSearchParams();
  params.set('view', state.view);
  params.set('library', state.libraryId);
  if (state.folder) params.set('folder', state.folder);
  params.set('recursive', String(state.recursive));
  localStorage.setItem('foto-nas-state', JSON.stringify({
    view: state.view,
    libraryId: state.libraryId,
    folder: state.folder,
    recursive: state.recursive,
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

async function loadLibraries() {
  try {
    state.libraries = await api('/api/libraries');
    if (state.libraryId !== 'all' && !state.libraries.some((item) => String(item.id) === state.libraryId)) {
      state.libraryId = 'all';
    }
    renderSidebar();
  } catch (error) {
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
  document.querySelectorAll('.nav-item').forEach((button) => {
    button.classList.toggle('active', button.dataset.view === state.view);
  });
  elements.folderTreeSection.classList.toggle('hidden', state.view !== 'folders');
}

function setView(view) {
  state.view = view;
  syncUrl();
  loadView();
}

async function loadView() {
  clearError();
  renderSidebar();
  elements.recursiveControl.classList.toggle('hidden', state.view !== 'folders');
  if (state.view === 'photos') {
    elements.pageTitle.textContent = 'Foto';
    elements.pageSubtitle.textContent = 'Foto e video della libreria attiva';
    await loadMedia();
  } else if (state.view === 'folders') {
    elements.pageTitle.textContent = 'Cartelle';
    elements.pageSubtitle.textContent = 'Esplora le directory della libreria attiva';
    await loadFolders();
  } else {
    elements.pageTitle.textContent = 'Impostazioni';
    elements.pageSubtitle.textContent = 'Gestione librerie e scansioni';
    await renderSettings();
  }
}

function selectedLibraryName() {
  if (state.libraryId === 'all') return 'Tutte';
  return state.libraries.find((item) => String(item.id) === state.libraryId)?.name || 'Libreria';
}

async function loadMedia() {
  if (state.grid) {
    state.grid.resizeObserver.disconnect();
  }
  state.mediaItems = [];
  state.offset = 0;
  state.total = 0;
  state.grid = null;
  elements.content.innerHTML = '<div class="empty">Caricamento…</div>';
  await loadMore();
}

async function loadMore() {
  if (state.offset > 0 && state.offset >= state.total) return;
  const params = new URLSearchParams({
    libraryId: state.libraryId,
    offset: String(state.offset),
    limit: '80',
    recursive: String(state.recursive),
  });
  if (state.view === 'folders' && state.folder) params.set('folder', state.folder);
  try {
    const result = await api(`/api/media?${params.toString()}`);
    state.total = result.total;
    state.mediaItems.push(...result.items);
    state.offset += result.items.length;
    renderGrid();
  } catch (error) {
    showError(error);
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
  state.grid = new VirtualGrid(viewport, content, state.mediaItems, () => loadMore());
}

class VirtualGrid {
  constructor(viewport, content, items, loadMore) {
    this.viewport = viewport;
    this.content = content;
    this.items = items;
    this.loadMore = loadMore;
    this.layout = [];
    this.resizeObserver = new ResizeObserver(() => this.rebuild());
    this.resizeObserver.observe(viewport);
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
      if (!groups.has(label)) groups.set(label, []);
      groups.get(label).push(item);
    }
    let top = 0;
    this.layout = [];
    for (const [label, groupItems] of groups) {
      this.layout.push({ type: 'header', top, bottom: top + 40, label });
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
    const top = this.viewport.scrollTop - 300;
    const bottom = this.viewport.scrollTop + this.viewport.clientHeight + 300;
    const visible = this.layout.filter((entry) => entry.bottom >= top && entry.top <= bottom);
    this.content.replaceChildren();
    for (const entry of visible) {
      if (entry.type === 'header') {
        const header = document.createElement('div');
        header.className = 'date-header';
        header.style.top = `${entry.top}px`;
        header.textContent = entry.label;
        this.content.append(header);
      } else {
        const card = createMediaCard(entry.item);
        card.style.left = `${entry.left}px`;
        card.style.top = `${entry.top}px`;
        card.style.width = `${entry.width}px`;
        card.style.height = `${entry.height}px`;
        this.content.append(card);
      }
    }
  }
}

function createMediaCard(item) {
  const card = document.createElement('button');
  card.className = 'media-card';
  card.title = item.path;
  card.addEventListener('click', () => openViewer(item.id));
  const fallback = document.createElement('div');
  fallback.className = 'fallback';
  fallback.textContent = item.type === 'video' ? '▶ Video' : 'Media';
  card.append(fallback);
  if (item.thumbPath) {
    const image = document.createElement('img');
    image.loading = 'lazy';
    image.alt = item.path;
    image.src = `/api/media/${item.id}/thumbnail`;
    image.addEventListener('error', () => image.remove());
    card.prepend(image);
  }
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

async function loadFolders() {
  const path = state.libraryId === 'all' ? '/api/folders' : `/api/libraries/${state.libraryId}/folders`;
  try {
    const directories = await api(path);
    renderFolderTree(directories);
    if (!directories.some((directory) => directory.path === state.folder) && directories.length > 0) {
      state.folder = directories[0].path;
      syncUrl();
    }
    await loadMedia();
  } catch (error) {
    showError(error);
  }
}

function renderFolderTree(directories) {
  elements.folderTree.innerHTML = '';
  const nodes = new Map();
  const roots = [];
  for (const directory of directories) {
    nodes.set(directory.path, { ...directory, children: [] });
  }
  for (const directory of directories) {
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
      syncUrl();
      loadMedia();
      renderFolderTree(directories);
    });
    wrapper.append(button);
    for (const child of node.children) appendNode(child, wrapper);
    container.append(wrapper);
  };
  for (const root of roots) appendNode(root, elements.folderTree);
}

async function renderSettings() {
  await loadLibraries();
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
  try {
    if (state.editingLibraryId) {
      await api(`/api/libraries/${state.editingLibraryId}`, { method: 'PUT', body: JSON.stringify(body) });
    } else {
      await api('/api/libraries', { method: 'POST', body: JSON.stringify(body) });
    }
    resetLibraryForm();
    await renderSettings();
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
    showError(new Error('Scansione pianificata. Aggiorna tra pochi secondi.'));
    setTimeout(() => renderSettings(), 1800);
  } catch (error) {
    showError(error);
  }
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
  button.addEventListener('click', () => setView(button.dataset.view));
});
elements.librarySelect.addEventListener('change', () => {
  state.libraryId = elements.librarySelect.value;
  state.folder = null;
  syncUrl();
  loadView();
});
elements.recursiveToggle.addEventListener('change', () => {
  state.recursive = elements.recursiveToggle.checked;
  syncUrl();
  loadMedia();
});
document.querySelector('#refresh-button').addEventListener('click', loadView);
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
  loadView();
});

readInitialState();
if (localStorage.getItem('foto-nas-sidebar') === 'collapsed') document.body.classList.add('sidebar-collapsed');
await loadLibraries();
await loadView();
