/* Still — local-first music player. Audio blobs and playlists live in IndexedDB. */
(() => {
  const DB_NAME = 'still-music-library', DB_VERSION = 1;
  const $ = id => document.getElementById(id);
  const audio = $('audio');
  let db, tracks = [], playlists = [], activePlaylist = null, currentId = null, queue = [], sortNewest = true;
  let shuffle = false, repeatMode = 0, toastTimer;
  const objectUrls = new Map();

  const request = req => new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

  function openDb() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const d = req.result;
        const ts = d.createObjectStore('tracks', { keyPath: 'id' });
        ts.createIndex('addedAt', 'addedAt');
        d.createObjectStore('playlists', { keyPath: 'id' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  function tx(store, mode = 'readonly') {
    return db.transaction(store, mode).objectStore(store);
  }
  const all = store => request(tx(store).getAll());

  function toast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2500);
  }

  function formatTime(s) {
    if (!Number.isFinite(s)) return '0:00';
    return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  }

  function safeTitle(name) {
    return name.replace(/\.[^.]+$/, '').replace(/[._]+/g, ' ').trim() || 'Untitled';
  }

  function urlFor(track) {
    if (!objectUrls.has(track.id)) objectUrls.set(track.id, URL.createObjectURL(track.blob));
    return objectUrls.get(track.id);
  }

  async function refresh() {
    [tracks, playlists] = await Promise.all([all('tracks'), all('playlists')]);
    render();
  }

  function visibleTracks() {
    let list = tracks.filter(t =>
      !activePlaylist || playlists.find(p => p.id === activePlaylist)?.trackIds.includes(t.id)
    );
    return list.sort((a, b) => sortNewest ? b.addedAt - a.addedAt : a.title.localeCompare(b.title));
  }

  function render() {
    $('trackCount').textContent = tracks.length;
    const strip = $('playlistStrip');
    strip.replaceChildren();

    const lib = document.createElement('button');
    lib.className = 'playlist-chip' + (!activePlaylist ? ' active' : '');
    lib.textContent = 'All music';
    lib.onclick = () => { activePlaylist = null; render(); };
    strip.append(lib);

    playlists.forEach(p => {
      const b = document.createElement('button');
      b.className = 'playlist-chip' + (activePlaylist === p.id ? ' active' : '');
      b.textContent = p.name;
      b.onclick = () => { activePlaylist = p.id; render(); };
      strip.append(b);
    });

    $('listTitle').textContent = activePlaylist
      ? (playlists.find(p => p.id === activePlaylist)?.name || 'Playlist')
      : 'Recently added';

    $('sortBtn').textContent = sortNewest ? 'Newest first⌄' : 'Title A–Z⌄';
    const list = $('trackList');
    list.replaceChildren();
    const shown = visibleTracks();
    $('emptyState').classList.toggle('hidden', shown.length > 0);
    $('emptyState').querySelector('h3').textContent =
      tracks.length ? 'Nothing in this playlist yet.' : 'Your first song goes here.';

    shown.forEach(t => {
      const li = document.createElement('li');
      li.className = 'track' + (currentId === t.id ? ' playing' : '');
      li.tabIndex = 0;
      li.setAttribute('role', 'button');
      li.setAttribute('aria-label', `Play ${t.title}`);

      const ic = document.createElement('span');
      ic.className = 'track-icon';
      ic.textContent = currentId === t.id ? '♫' : '♪';

      const meta = document.createElement('span');
      meta.className = 'track-name';
      const title = document.createElement('strong');
      title.textContent = t.title;
      const sub = document.createElement('span');
      sub.textContent = t.artist || 'On this device';
      meta.append(title, sub);

      const time = document.createElement('time');
      time.textContent = t.duration ? formatTime(t.duration) : '';

      const more = document.createElement('button');
      more.className = 'track-more';
      more.textContent = '···';
      more.setAttribute('aria-label', `Add ${t.title} to playlist`);
      more.onclick = e => { e.stopPropagation(); showAddToPlaylist(t.id); };

      li.append(ic, meta, time, more);
      li.onclick = () => play(t.id);
      li.onkeydown = e => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          play(t.id);
        }
      };
      list.append(li);
    });
  }

  async function importFiles(fileList) {
    const files = [...fileList].filter(f =>
      f.type.startsWith('audio/') || /\.(mp3|m4a|aac|wav|ogg|flac|opus)$/i.test(f.name)
    );
    if (!files.length) { toast('Choose audio files to add.'); return; }

    const prepared = [];
    for (const file of files) {
      let duration = 0;
      try { duration = await readDuration(file); } catch {}
      prepared.push({
        id: crypto.randomUUID(),
        title: safeTitle(file.name),
        artist: '',
        album: '',
        duration,
        size: file.size,
        mime: file.type || 'audio/mpeg',
        blob: file,
        addedAt: Date.now() + prepared.length
      });
    }

    const store = tx('tracks', 'readwrite');
    for (const track of prepared) store.put(track);
    await new Promise((res, rej) => {
      store.transaction.oncomplete = res;
      store.transaction.onerror = () => rej(store.transaction.error);
    });

    const done = prepared.length;
    await refresh();
    toast(`${done} ${done === 1 ? 'song' : 'songs'} added for offline listening.`);
  }

  function readDuration(file) {
    return new Promise((resolve, reject) => {
      const u = URL.createObjectURL(file), a = new Audio();
      a.preload = 'metadata';
      a.onloadedmetadata = () => {
        const d = a.duration;
        URL.revokeObjectURL(u);
        resolve(d);
      };
      a.onerror = () => { URL.revokeObjectURL(u); reject(); };
      a.src = u;
    });
  }

  // Keep Media Session handlers registered independently of track changes.
  // iOS may deliver lock-screen commands after the page has been backgrounded.
  function setMediaPlaybackState(state) {
    if (!('mediaSession' in navigator)) return;
    try { navigator.mediaSession.playbackState = state; } catch (error) {
      console.warn('Still: unable to update media playback state.', error);
    }
  }

  async function resumeFromMediaControl() {
    if (!audio.src || !currentId) return;
    try {
      await audio.play();
    } catch (error) {
      console.warn('Still: lock-screen play request was rejected.', error);
      setMediaPlaybackState('paused');
    }
  }

  function registerMediaSessionHandlers() {
    if (!('mediaSession' in navigator)) return;
    const session = navigator.mediaSession;
    const handlers = {
      play: resumeFromMediaControl,
      pause: () => audio.pause(),
      stop: () => audio.pause(),
      previoustrack: previous,
      nexttrack: next,
      seekbackward: details => {
        const offset = Number.isFinite(details.seekOffset) ? details.seekOffset : 10;
        audio.currentTime = Math.max(0, audio.currentTime - offset);
      },
      seekforward: details => {
        const offset = Number.isFinite(details.seekOffset) ? details.seekOffset : 10;
        if (Number.isFinite(audio.duration)) {
          audio.currentTime = Math.min(audio.duration, audio.currentTime + offset);
        }
      },
      seekto: details => {
        if (Number.isFinite(details.seekTime)) {
          audio.currentTime = details.seekTime;
        }
      }
    };

    for (const [action, handler] of Object.entries(handlers)) {
      try { session.setActionHandler(action, handler); }
      catch (error) {
        // Some iOS/browser versions do not implement every optional action.
        console.debug(`Still: media action "${action}" is unavailable.`, error);
      }
    }
  }

  function updateSession(track) {
    if (!('mediaSession' in navigator) || !track) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: track.title,
        artist: track.artist || 'Still',
        album: track.album || 'Personal library'
      });
    } catch (error) {
      console.warn('Still: unable to update media metadata.', error);
    }
    setMediaPlaybackState(audio.paused ? 'paused' : 'playing');
  }

  async function play(id) {
    const t = tracks.find(x => x.id === id);
    if (!t) return;

    currentId = id;
    if (!queue.length || !queue.includes(id)) queue = visibleTracks().map(x => x.id);

    // Update the source and lock-screen metadata before asking playback to start.
    audio.src = urlFor(t);
    $('player').classList.remove('hidden');
    $('nowTitle').textContent = t.title;
    $('nowArtist').textContent = t.artist || 'On this device';
    $('cover').textContent = '♫';
    updateSession(t);

    try {
      await audio.play();
    } catch (error) {
      $('playBtn').textContent = '▶';
      setMediaPlaybackState('paused');
      console.warn('Still: playback could not start.', error);
      toast('Tap play to start this song.');
    }
    render();
  }

  function next() {
    if (!queue.length) return;
    let i = queue.indexOf(currentId), id;
    if (shuffle) {
      const choices = queue.filter(x => x !== currentId);
      if (!choices.length) return;
      id = choices[Math.floor(Math.random() * choices.length)];
    } else {
      id = queue[(i + 1) % queue.length];
    }
    if (i === queue.length - 1 && !shuffle && repeatMode === 0) {
      audio.pause();
      audio.currentTime = 0;
      return;
    }
    play(id);
  }

  function previous() {
    if (audio.currentTime > 3) {
      audio.currentTime = 0;
      return;
    }
    const i = queue.indexOf(currentId);
    if (queue.length) play(queue[(i - 1 + queue.length) % queue.length]);
  }

  function showAddToPlaylist(trackId) {
    if (!playlists.length) { toast('Create a playlist first.'); return; }
    const holder = $('playlistChoices');
    holder.replaceChildren();
    playlists.forEach(p => {
      const label = document.createElement('label');
      label.className = 'choice';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = p.trackIds.includes(trackId);
      cb.onchange = () => {
        p.trackIds = cb.checked
          ? [...new Set([...p.trackIds, trackId])]
          : p.trackIds.filter(x => x !== trackId);
        tx('playlists', 'readwrite').put(p);
      };
      label.append(cb, document.createTextNode(p.name));
      holder.append(label);
    });
    $('addToPlaylistDialog').showModal();
  }

  // Register handlers as soon as the app script runs, not only after a song starts.
  registerMediaSessionHandlers();

  $('importBtn').onclick = $('emptyImport').onclick = () => $('fileInput').click();
  $('folderBtn').onclick = () => $('folderInput').click();
  $('fileInput').onchange = e => { importFiles(e.target.files); e.target.value = ''; };
  $('folderInput').onchange = e => { importFiles(e.target.files); e.target.value = ''; };

  $('newPlaylist').onclick = () => {
    $('playlistName').value = '';
    $('playlistDialog').showModal();
  };
  $('playlistForm').onsubmit = e => {
    if (e.submitter?.value === 'cancel') return;
    e.preventDefault();
    const name = $('playlistName').value.trim();
    if (!name) return;
    const p = { id: crypto.randomUUID(), name, trackIds: [] };
    tx('playlists', 'readwrite').put(p);
    $('playlistDialog').close();
    refresh();
    toast('Playlist created.');
  };

  $('sortBtn').onclick = () => { sortNewest = !sortNewest; render(); };
  $('playBtn').onclick = () => audio.paused ? resumeFromMediaControl() : audio.pause();

  audio.onplay = () => {
    $('playBtn').textContent = 'Ⅱ';
    setMediaPlaybackState('playing');
  };
  audio.onpause = () => {
    $('playBtn').textContent = '▶';
    setMediaPlaybackState('paused');
  };
  audio.onended = () => {
    if (repeatMode === 2) {
      audio.currentTime = 0;
      audio.play().catch(error => console.warn('Still: repeat playback failed.', error));
    } else if (repeatMode === 1 || shuffle || queue.indexOf(currentId) < queue.length - 1) {
      next();
    }
  };
  audio.ontimeupdate = () => {
    if (Number.isFinite(audio.duration)) {
      $('seek').value = Math.round(audio.currentTime / audio.duration * 1000);
    }
    $('elapsed').textContent = formatTime(audio.currentTime);
    $('duration').textContent = formatTime(audio.duration);
    if ('mediaSession' in navigator && audio.duration && Number.isFinite(audio.duration)) {
      try {
        navigator.mediaSession.setPositionState({
          duration: audio.duration,
          playbackRate: audio.playbackRate,
          position: audio.currentTime
        });
      } catch (error) {
        // Position state is optional and can be rejected during source changes.
      }
    }
  };

  $('seek').oninput = e => {
    if (audio.duration) audio.currentTime = audio.duration * e.target.value / 1000;
  };
  $('nextBtn').onclick = next;
  $('prevBtn').onclick = previous;

  $('shuffleBtn').onclick = () => {
    shuffle = !shuffle;
    $('shuffleBtn').classList.toggle('active', shuffle);
    toast(shuffle ? 'Shuffle on' : 'Shuffle off');
  };

  $('repeatBtn').onclick = () => {
    repeatMode = (repeatMode + 1) % 3;
    $('repeatBtn').classList.toggle('active', repeatMode > 0);
    $('repeatBtn').textContent = repeatMode === 2 ? '↻¹' : '↻';
    $('repeatBtn').title = ['Repeat off', 'Repeat all', 'Repeat one'][repeatMode];
    $('repeatBtn').setAttribute('aria-label', $('repeatBtn').title);
  };
  $('queueAdd').onclick = () => currentId && showAddToPlaylist(currentId);

  let installPrompt;
  $('installBtn').onclick = async () => {
    if (!installPrompt) return;
    installPrompt.prompt();
    await installPrompt.userChoice;
    installPrompt = null;
    $('installBtn').classList.add('hidden');
  };
  window.addEventListener('beforeinstallprompt', e => {
    e.preventDefault();
    installPrompt = e;
    $('installBtn').classList.remove('hidden');
  });

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => navigator.serviceWorker.register('./sw.js').catch(() => {}));
  }

  (async () => {
    try {
      db = await openDb();
      await refresh();
    } catch (e) {
      console.error(e);
      toast('Local music storage is unavailable in this browser.');
    }
  })();
})();
