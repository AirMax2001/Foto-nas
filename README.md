# Foto-nas
Galleria leggera per foto e video, che può spostare file nel cestino.

## Portainer
Stacks > Add stack > Repository: URL del repo, compose `docker-compose.yml`.
Variabili: `FOTO_DIR` = cartella del NAS che contiene tutte le foto (es. `/volume1/foto`), `PORTA` (opzionale).
Apri `http://IP-DEL-NAS:8080`, vai in Cartelle e usa percorsi che iniziano con `/media`.

Non ha password: usala solo in rete locale o tramite VPN.

## Riassunto per continuare in un'altra chat
- Richiesta: app semplice per Portainer su NAS debole (8 GB, CPU vecchia), perché Immich lagga con tante foto.
- Interfaccia: menu account (nome + percorso), Foto e Cartelle a sinistra, filtri tutti/foto/video, divisione per data, schermo intero.
- Fatto: FastAPI + SQLite, miniature 240px in background, anteprime 2048px su richiesta, griglia che carica solo i giorni visibili.
- File: `app.py`, `static/index.html`, `Dockerfile`, `docker-compose.yml`.
- Da provare sul NAS. Non incluso: login, conversione video.
- Aggiunto: barra di avanzamento; più cartelle sotto lo stesso nome (aggiungi di nuovo con lo stesso nome).
- Il NAS usa il Web editor di Portainer (senza git), porta 8085, foto in /volume1/home/Massi/MyPhoto (da confermare).
- Aggiunto: tasto Elimina, sposta in #cestino (volume senza :ro).
- Aggiunto: albero cartelle con filtro, selezione multipla e spostamento. Cestino: proposto tasto Svuota cestino, da decidere.
