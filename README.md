# Foto NAS

Applicazione self-hosted leggera per foto/video, progettata per ASUSTOR AS6102T (x86_64), deploy tramite Portainer e repository GHCR.

## Funzioni MVP

- Backend Fastify/TypeScript, SQLite WAL, worker incrementale seriale.
- SPA senza framework con griglia virtualizzata, lazy thumbnail, gruppi per data EXIF/mtime.
- Viewer foto con zoom/pan/rotazione non distruttiva e fullscreen.
- Viewer video con HTTP 206 Range e fullscreen.
- Sidebar collassabile, libreria attiva persistente in URL/localStorage.
- Foto, Cartelle con albero ricorsivo, Impostazioni → Librerie.
- Librerie con uno o più path interni alla root NAS, validati server-side contro traversal/symlink escape.
- Scan incrementale con fingerprint mtime+size, hash SHA-256, debounce e lock seriale.
- Thumbnail WebP; estrazione frame video tramite ffmpeg senza transcodifica automatica.
- Media originali montati esclusivamente in sola lettura.
- `GET /healthz`, validazione env all'avvio e log errori reali.

## Albero completo

```text
Foto-nas/
├── .github/
│   └── workflows/
│       └── build-and-push.yml
├── public/
│   ├── app.js
│   ├── index.html
│   └── styles.css
├── src/
│   ├── config.ts
│   ├── db.ts
│   ├── media.ts
│   ├── routes.ts
│   ├── scanner.ts
│   ├── server.ts
│   ├── thumbnail.ts
│   ├── types.ts
│   └── zod.ts
├── tests/
│   └── config.test.ts
├── .gitignore
├── Dockerfile
├── docker-compose.yml
├── package.json
├── package-lock.json
├── README.md
└── tsconfig.json
```

## Sviluppo locale

Requisiti: Node.js 22+, npm, ffmpeg.

```bash
cd /percorso/Foto-nas
npm ci
npm run build
npm test
NAS_ROOT=/percorso/root-nas DATA_DIR=/tmp/foto-nas-data CACHE_DIR=/tmp/foto-nas-cache npm start
```

Apri `http://localhost:3000`. La root NAS deve esistere e essere leggibile. In sviluppo può essere una cartella locale.

## Pubblicazione su GitHub/GHCR

### 1. Crea il repository GitHub vuoto

Su GitHub: **New repository**, nome consigliato `Foto-nas`, senza README, `.gitignore` o licenza. Il workflow usa automaticamente `GITHUB_REPOSITORY`, quindi owner e nome vengono ricavati dal repository.

### 2. Carica il codice

Sostituisci `OWNER` con il tuo account/organizzazione:

```bash
cd /percorso/Foto-nas
git init -b main
git add .
git commit -m "Initial commit"
git remote add origin https://github.com/OWNER/Foto-nas.git
git push -u origin main
```

Se il repository GitHub è già stato creato con un README, crea prima il repository vuoto oppure allinea la history con `git pull --rebase origin main`.

### 3. Attiva il workflow

Il push su `main` avvia `.github/workflows/build-and-push.yml`. GitHub Actions usa `GITHUB_TOKEN` con permesso `packages: write` e pubblica:

```text
ghcr.io/OWNER/foto-nas:latest
ghcr.io/OWNER/foto-nas:<commit-sha>
```

Il nome GHCR viene convertito automaticamente in minuscolo. Controlla **Actions** finché il job non è verde.

### 4. Visibilità del package GHCR

1. Apri **GitHub → Packages**.
2. Seleziona il package `foto-nas`.
3. **Package settings → Change visibility**.
4. Seleziona **Public** per pull senza autenticazione, oppure **Private** per richiedere autenticazione.

Per un package privato, crea un Personal Access Token GitHub con scope `read:packages`, poi registra in Portainer **Registries → Add registry → GitHub Container Registry** usando username GitHub e PAT come password.

## Avvio su Portainer

### 1. Prepara il path NAS

Sull'ASUSTOR individua il percorso host della root contenente tutte le foto, per esempio:

```text
/volume1/Foto
```

Questa root viene montata nel container come `/nas:ro`. I file originali non sono mai scritti, rinominati o spostati.

### 2. Crea lo stack

In Portainer:

1. **Stacks → Add stack**.
2. Nome: `foto-nas`.
3. Seleziona **Web editor** e incolla il contenuto di `docker-compose.yml`.
4. Compila le environment variables:

```text
GHCR_OWNER=OWNER
GHCR_REPO=foto-nas
NAS_ROOT=/volume1/Foto
PORT=3000
MEM_LIMIT=1g
CPUS=1.5
SCAN_DEBOUNCE_MS=1500
MAX_SCAN_DEPTH=32
```

`GHCR_OWNER` deve essere l'owner GitHub esatto; `GHCR_REPO` deve essere `foto-nas` (o il nome reale del repository). Il compose usa solo `image: ghcr.io/...`, quindi Portainer scarica l'immagine costruita da GitHub Actions.

5. Deploy lo stack.
6. Apri `http://IP-ASUSTOR:3000`.

### 3. Configura una libreria

In **Impostazioni → Librerie**:

1. Inserisci un nome custom, per esempio `massi`.
2. Inserisci uno o più path interni, uno per riga, per esempio `/massifoto1` e `/massifoto2`.
3. Salva.
4. Premi **Scansiona**.

I path sono relativi alla root `/nas`; quindi `/massifoto1` corrisponde a `/volume1/Foto/massifoto1` sull'host. Il server accetta solo directory reali dentro `/nas`, rifiuta `..`, path assoluti esterni e symlink che escano dalla root.

## Variabili ambiente

| Variabile | Default | Descrizione |
|---|---:|---|
| `PORT` | `3000` | Porta interna |
| `HOST` | `0.0.0.0` | Bind |
| `NAS_ROOT` | `/nas` | Root NAS interna |
| `DATA_DIR` | `/data` | SQLite e indice |
| `CACHE_DIR` | `/cache` | Thumbnail |
| `SCAN_DEBOUNCE_MS` | `1500` | Debounce scan manuale |
| `WORKER_CONCURRENCY` | `1` | Un solo worker thumbnail |
| `MAX_SCAN_DEPTH` | `32` | Profondità massima |

## API principali

- `GET /healthz`
- `GET /api/libraries`
- `POST /api/libraries`
- `PUT /api/libraries/:id`
- `DELETE /api/libraries/:id`
- `POST /api/libraries/:id/scan`
- `GET /api/libraries/:id/folders`
- `GET /api/folders`
- `GET /api/media?libraryId=&folder=&recursive=&offset=&limit=`
- `GET /api/media/:id`
- `GET /api/media/:id/thumbnail`
- `GET /api/media/:id/original` (Range per video)

## Aggiornamento

Ogni push su `main` genera `latest`. In Portainer, seleziona lo stack → **Pull and redeploy**. I volumi `foto-nas-data` e `foto-nas-cache` sono separati e persistono tra gli aggiornamenti.

## Fase 2

Il dominio è separato in librerie, media e repository. Account/ACL per libreria e upload mobile su landing separata non sono esposti come endpoint finti: saranno aggiunti solo quando saranno implementati con autenticazione e autorizzazione reali.
