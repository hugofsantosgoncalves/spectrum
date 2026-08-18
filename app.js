(() => {
  'use strict';
  const $ = id => document.getElementById(id);

  // Chaos: snapshot presente no repositório público de disassembly.
  // O CDN evita o bloqueio CORS observado no carregamento direto do Archive.org.
  const CHAOS_CDN = 'https://cdn.jsdelivr.net/gh/lewster32/chaos-disassembly@master/sources/chaos.z80';
  const CHAOS_RAW = 'https://raw.githubusercontent.com/lewster32/chaos-disassembly/master/sources/chaos.z80';

  // Rebelstar 1 Player: snapshot original preservado no Internet Archive.
  // Julian Gollop autorizou a duplicação/distribuição para uso em emuladores.
  const REBELSTAR_ARCHIVE = 'https://archive.org/download/zx_Rebel_Star_1_Player_1986_Firebird_Software/Rebel_Star_1_Player_1986_Firebird_Software.z80';

  let emu = null;
  let started = false;
  let audioEnabled = true;
  let pendingLocalTitle = '';
  let chaosWizardCount = 2;


  // Biblioteca pessoal persistente. Os ficheiros binários são guardados em
  // IndexedDB, por isso o utilizador só precisa de os escolher uma vez.
  const LIB_DB='zx-spectrum-personal-library';
  const LIB_VERSION=1;
  const LIB_STORE='games';
  const ALLOWED_EXT=new Set(['tap','tzx','sna','z80']);
  let libraryDbPromise=null;

  function openLibraryDb(){
    if(libraryDbPromise) return libraryDbPromise;
    libraryDbPromise=new Promise((resolve,reject)=>{
      if(!('indexedDB' in window)) return reject(new Error('IndexedDB indisponível'));
      const req=indexedDB.open(LIB_DB,LIB_VERSION);
      req.onupgradeneeded=()=>{
        const db=req.result;
        if(!db.objectStoreNames.contains(LIB_STORE)){
          const store=db.createObjectStore(LIB_STORE,{keyPath:'id'});
          store.createIndex('title','title',{unique:false});
          store.createIndex('addedAt','addedAt',{unique:false});
        }
      };
      req.onsuccess=()=>resolve(req.result);
      req.onerror=()=>reject(req.error||new Error('Erro a abrir a biblioteca'));
    });
    return libraryDbPromise;
  }

  function txRequest(req){
    return new Promise((resolve,reject)=>{
      req.onsuccess=()=>resolve(req.result);
      req.onerror=()=>reject(req.error||new Error('Erro na biblioteca'));
    });
  }

  async function libraryPut(record){
    const db=await openLibraryDb();
    const tx=db.transaction(LIB_STORE,'readwrite');
    await txRequest(tx.objectStore(LIB_STORE).put(record));
  }

  async function libraryGet(id){
    const db=await openLibraryDb();
    return await txRequest(db.transaction(LIB_STORE,'readonly').objectStore(LIB_STORE).get(id));
  }

  async function libraryGetAll(){
    const db=await openLibraryDb();
    const rows=await txRequest(db.transaction(LIB_STORE,'readonly').objectStore(LIB_STORE).getAll());
    return (rows||[]).sort((a,b)=>(b.lastPlayed||0)-(a.lastPlayed||0) || (b.addedAt||0)-(a.addedAt||0) || a.title.localeCompare(b.title));
  }

  async function libraryDelete(id){
    const db=await openLibraryDb();
    await txRequest(db.transaction(LIB_STORE,'readwrite').objectStore(LIB_STORE).delete(id));
  }

  function fileExtension(name){
    const m=String(name||'').toLowerCase().match(/\.([a-z0-9]+)$/);
    return m?m[1]:'';
  }

  function cleanGameTitle(name){
    return String(name||'Jogo')
      .replace(/\.(tap|tzx|sna|z80)$/i,'')
      .replace(/[._]+/g,' ')
      .replace(/\s+/g,' ')
      .trim() || 'Jogo';
  }

  function gameId(file){
    const raw=[file.name.toLowerCase(),file.size,file.lastModified||0].join('|');
    let h=2166136261;
    for(let i=0;i<raw.length;i++){ h^=raw.charCodeAt(i); h=Math.imul(h,16777619); }
    return 'game-'+(h>>>0).toString(16);
  }

  async function addFilesToLibrary(fileList){
    const files=Array.from(fileList||[]);
    if(!files.length) return;
    let added=0, rejected=0;
    const model=$('machineSelect').value==='128'?'128':'48';
    setStatus('A ADICIONAR '+files.length+' JOGO'+(files.length===1?'':'S')+'…');
    for(const file of files){
      const ext=fileExtension(file.name);
      if(!ALLOWED_EXT.has(ext)){ rejected++; continue; }
      try{
        const existing=await libraryGet(gameId(file)).catch(()=>null);
        await libraryPut({
          id:gameId(file),
          title:existing?.title||cleanGameTitle(file.name),
          fileName:file.name,
          format:ext.toUpperCase(),
          model:existing?.model||model,
          data:await file.arrayBuffer(),
          size:file.size,
          addedAt:existing?.addedAt||Date.now(),
          lastPlayed:existing?.lastPlayed||0
        });
        added++;
      }catch(err){ console.error('Falha ao guardar',file.name,err); rejected++; }
    }
    await renderLibrary();
    if(added) setStatus(added+' JOGO'+(added===1?' ADICIONADO':'S ADICIONADOS')+' À BIBLIOTECA'+(rejected?' • '+rejected+' IGNORADO(S)':''));
    else setStatus('NENHUM FICHEIRO COMPATÍVEL FOI ADICIONADO',true);
  }

  async function playLibraryGame(id){
    try{
      const game=await libraryGet(id);
      if(!game) throw new Error('Jogo não encontrado');
      if(!requireEmu()) return;
      $('machineSelect').value=game.model==='128'?'128':'48';
      applyModel();
      selectControls('keyboardControls');
      enterGameMode(game.title);
      setStatus('A CARREGAR • '+game.title.toUpperCase());
      const buf=game.data;
      if(emu.stop) emu.stop();
      emu.loadFile(game.fileName,buf,{autoload:true});
      if(emu.start) emu.start();
      game.lastPlayed=Date.now();
      await libraryPut(game);
      scheduleFit();
      setStatus('EMULAÇÃO ATIVA • '+game.title.toUpperCase());
      renderLibrary($('gameSearch').value);
    }catch(err){
      console.error(err);
      setStatus('NÃO FOI POSSÍVEL ABRIR O JOGO',true);
    }
  }

  async function toggleGameModel(id){
    const game=await libraryGet(id);
    if(!game) return;
    game.model=game.model==='128'?'48':'128';
    await libraryPut(game);
    await renderLibrary($('gameSearch').value);
    setStatus(game.title.toUpperCase()+' • DEFINIDO COMO SPECTRUM '+game.model+'K');
  }

  async function removeLibraryGame(id){
    const game=await libraryGet(id);
    if(!game) return;
    if(!confirm('Remover "'+game.title+'" da biblioteca deste dispositivo?')) return;
    await libraryDelete(id);
    await renderLibrary($('gameSearch').value);
    setStatus('REMOVIDO • '+game.title.toUpperCase());
  }

  function makeSavedGameTile(game){
    const row=document.createElement('div');
    row.className='saved-game-tile';
    row.dataset.search=(game.title+' '+game.fileName+' '+game.format).toLowerCase();

    const play=document.createElement('button');
    play.className='saved-game-main';
    play.innerHTML='<div class="saved-art"><span>'+game.format+'</span></div>'+
      '<div class="game-copy"><strong></strong><span></span><small></small></div><b>▶</b>';
    play.querySelector('strong').textContent=game.title;
    play.querySelector('.game-copy span').textContent='Spectrum '+game.model+'K • '+game.format+' • '+Math.max(1,Math.round(game.size/1024))+' KB';
    play.querySelector('small').textContent=game.lastPlayed?'Guardado • jogado recentemente':'Guardado neste dispositivo';
    play.addEventListener('click',()=>playLibraryGame(game.id));

    const actions=document.createElement('div');
    actions.className='saved-game-actions';
    const modelBtn=document.createElement('button');
    modelBtn.className='mini-action';
    modelBtn.textContent=game.model+'K';
    modelBtn.title='Alternar entre Spectrum 48K e 128K';
    modelBtn.addEventListener('click',()=>toggleGameModel(game.id));
    const del=document.createElement('button');
    del.className='mini-action danger';
    del.textContent='✕';
    del.title='Remover da biblioteca';
    del.addEventListener('click',()=>removeLibraryGame(game.id));
    actions.append(modelBtn,del);
    row.append(play,actions);
    return row;
  }

  async function renderLibrary(query=''){
    const host=$('userGames');
    if(!host) return;
    const all=await libraryGetAll().catch(err=>{ console.warn(err); return []; });
    const q=String(query||'').trim().toLowerCase();
    const rows=q?all.filter(g=>(g.title+' '+g.fileName+' '+g.format).toLowerCase().includes(q)):all;
    host.innerHTML='';
    rows.forEach(game=>host.appendChild(makeSavedGameTile(game)));
    $('emptyLibrary').classList.toggle('hidden',all.length>0);
    if(q && !rows.length){
      const none=document.createElement('div');
      none.className='search-empty';
      none.textContent='Nenhum jogo corresponde à pesquisa.';
      host.appendChild(none);
    }
  }

  const keyDefs = [
    ['1','1'],['2','2'],['3','3'],['4','4'],['5','5'],['6','6'],['7','7'],['8','8'],['9','9'],['0','0'],
    ['Q','q'],['W','w'],['E','e'],['R','r'],['T','t'],['Y','y'],['U','u'],['I','i'],['O','o'],['P','p'],
    ['A','a'],['S','s'],['D','d'],['F','f'],['G','g'],['H','h'],['J','j'],['K','k'],['L','l'],['ENTER','Enter'],
    ['SHIFT','Shift'],['Z','z'],['X','x'],['C','c'],['V','v'],['B','b'],['N','n'],['M','m'],['SPACE',' ']
  ];

  function setStatus(text, bad=false){
    const s=$('status');
    s.textContent=text;
    s.classList.toggle('bad',bad);
  }

  function buildKeyboard(){
    const kb=$('keyboard');
    keyDefs.forEach(([label,key])=>{
      const b=document.createElement('button');
      b.textContent=label;
      b.dataset.key=key;
      if(label==='ENTER'||label==='SHIFT'||label==='SPACE') b.classList.add('wide');
      bindVirtualKey(b,key);
      kb.appendChild(b);
    });
  }

  function legacyKeyCode(key){
    if(key===' ') return 32;
    if(key==='Enter') return 13;
    if(key==='Shift') return 16;
    if(key==='Control') return 17;
    if(key==='ArrowLeft') return 37;
    if(key==='ArrowUp') return 38;
    if(key==='ArrowRight') return 39;
    if(key==='ArrowDown') return 40;
    if(/^\d$/.test(key)) return key.charCodeAt(0);
    if(/^[a-z]$/i.test(key)) return key.toUpperCase().charCodeAt(0);
    return 0;
  }

  function keyboardEvent(type,key){
    let code='';
    if(key===' ') code='Space';
    else if(key==='Enter') code='Enter';
    else if(key==='Shift') code='ShiftLeft';
    else if(key==='Control') code='ControlLeft';
    else if(key.startsWith('Arrow')) code=key;
    else if(/^\d$/.test(key)) code='Digit'+key;
    else if(/^[a-z]$/i.test(key)) code='Key'+key.toUpperCase();
    const legacy=legacyKeyCode(key);

    // JSSpeccy 2 instala handlers em document.onkeydown/onkeyup e lê keyCode.
    // Chamar esse handler diretamente é mais fiável para botões táteis do que
    // depender do keyCode read-only de KeyboardEvent sintético (Chrome/iOS).
    const legacyHandler = type==='keydown' ? document.onkeydown : document.onkeyup;
    if(typeof legacyHandler==='function' && legacy){
      const fake={
        key, code, keyCode:legacy, which:legacy,
        preventDefault(){}, stopPropagation(){},
        ctrlKey:false, altKey:false, shiftKey:key==='Shift', metaKey:false,
        repeat:false
      };
      try{ legacyHandler.call(document,fake); return; }catch(err){ console.warn('legacy key dispatch fallback',err); }
    }

    // Fallback para motores/navegadores que usem eventos DOM normais.
    const evt=new KeyboardEvent(type,{key,code,bubbles:true,cancelable:true,repeat:false});
    try{ Object.defineProperty(evt,'keyCode',{get:()=>legacy}); }catch(_){}
    try{ Object.defineProperty(evt,'which',{get:()=>legacy}); }catch(_){}
    document.dispatchEvent(evt);
  }

  function tapVirtualKey(key, holdMs=90){
    keyboardEvent('keydown',key);
    window.setTimeout(()=>keyboardEvent('keyup',key),holdMs);
  }

  function openWizardPicker(){
    if(!requireEmu()) return;
    $('wizardPicker').classList.remove('hidden');
    document.body.classList.add('picker-open');
  }

  function closeWizardPicker(){
    $('wizardPicker').classList.add('hidden');
    document.body.classList.remove('picker-open');
  }

  function bindVirtualKey(el,key){
    const down=e=>{e.preventDefault();el.classList.add('pressed');keyboardEvent('keydown',key)};
    const up=e=>{e.preventDefault();el.classList.remove('pressed');keyboardEvent('keyup',key)};
    el.addEventListener('pointerdown',down);
    ['pointerup','pointercancel','pointerleave'].forEach(t=>el.addEventListener(t,up));
  }

  function initVirtualKeys(){
    document.querySelectorAll('[data-key]').forEach(el=>{
      if(!el.closest('#keyboard')) bindVirtualKey(el,el.dataset.key);
    });
  }

  let resizeTimer=null;

  function fitSpectrumScreen(){
    const host=$('jsspeccy');
    if(!host) return;
    host.style.setProperty('width','100%','important');
    host.style.setProperty('height','100%','important');
    host.style.setProperty('position','relative','important');
    host.style.setProperty('overflow','hidden','important');

    const canvas=host.querySelector('canvas');
    if(!canvas) return;
    const stage=canvas.parentElement;
    const box=host.getBoundingClientRect();
    const sourceW=canvas.width || 320;
    const sourceH=canvas.height || 240;
    if(box.width<20 || box.height<20 || sourceW<1 || sourceH<1) return;

    // Mantém o framebuffer intacto e amplia APENAS a sua apresentação. Isto
    // evita lutar com as dimensões inline que o renderer volta a escrever.
    const zoom=Math.max(.1,Math.min(box.width/sourceW,box.height/sourceH));

    canvas.style.setProperty('width',sourceW+'px','important');
    canvas.style.setProperty('height',sourceH+'px','important');
    canvas.style.setProperty('max-width','none','important');
    canvas.style.setProperty('max-height','none','important');
    canvas.style.setProperty('image-rendering','pixelated','important');

    if(stage){
      stage.style.setProperty('position','absolute','important');
      stage.style.setProperty('left','50%','important');
      stage.style.setProperty('top','50%','important');
      stage.style.setProperty('width',sourceW+'px','important');
      stage.style.setProperty('height',sourceH+'px','important');
      stage.style.setProperty('margin','0','important');
      stage.style.setProperty('transform-origin','50% 50%','important');
      stage.style.setProperty('transform','translate(-50%,-50%) scale('+zoom+')','important');
    }
  }

  function scheduleFit(){
    clearTimeout(resizeTimer);
    requestAnimationFrame(fitSpectrumScreen);
    resizeTimer=setTimeout(fitSpectrumScreen,120);
    setTimeout(fitSpectrumScreen,500);
  }

  function patchChaosSetupPc(buffer){
    const copy=buffer.slice(0);
    const u8=new Uint8Array(copy);
    const pc=35321; // $89F9: início da rotina de configuração de jogadores do Chaos.
    if(u8.length>=34){
      if(u8[6]!==0 || u8[7]!==0){
        u8[6]=pc & 0xff;
        u8[7]=(pc>>8)&0xff;
      }else{
        // Z80 v2/v3: PC real está no cabeçalho estendido (bytes 32-33).
        u8[32]=pc & 0xff;
        u8[33]=(pc>>8)&0xff;
      }
    }
    return copy;
  }

  function modelConstant(value){
    if(!window.JSSpeccy || !JSSpeccy.Spectrum) return null;
    return value==='48' ? JSSpeccy.Spectrum.MODEL_48K : JSSpeccy.Spectrum.MODEL_128K;
  }

  function applyModel(){
    if(!emu || typeof emu.setModel!=='function') return;
    const model=modelConstant($('machineSelect').value);
    if(model) emu.setModel(model);
    scheduleFit();
  }

  function showEngineError(message){
    $('engineError').classList.remove('hidden');
    if(message) $('engineErrorText').textContent=message;
    setStatus('MOTOR INDISPONÍVEL',true);
  }

  function startEmulator(){
    $('boot').classList.add('hidden');
    if(started && emu) return true;
    $('engineError').classList.add('hidden');
    if(typeof window.JSSpeccy !== 'function'){
      started=false;
      showEngineError('Não foi possível obter o motor JSSpeccy. Confirma que tens Internet e toca em TENTAR NOVAMENTE.');
      return false;
    }
    try{
      $('jsspeccy').innerHTML='';
      emu=window.JSSpeccy('jsspeccy',{
        autostart:true,
        autoload:true,
        audio:true,
        border:true,
        dragToLoad:true,
        scaleFactor:2
      });
      started=true;
      if(emu.onChangeModel && typeof emu.onChangeModel.bind==='function'){
        emu.onChangeModel.bind(scheduleFit);
      }
      applyModel();
      scheduleFit();
      setStatus('EMULADOR ATIVO • '+($('machineSelect').value==='48'?'48K':'128K'));
      return true;
    }catch(err){
      console.error(err);
      started=false;
      emu=null;
      showEngineError('O motor foi descarregado, mas não conseguiu iniciar neste navegador. Recarrega a página e tenta novamente.');
      return false;
    }
  }

  function requireEmu(){
    return emu ? true : startEmulator();
  }

  async function requestImmersive(){
    const el=document.documentElement;
    try{
      if(document.fullscreenElement || document.webkitFullscreenElement) return true;
      if(el.requestFullscreen){ await el.requestFullscreen({navigationUI:'hide'}); return true; }
      if(el.webkitRequestFullscreen){ el.webkitRequestFullscreen(); return true; }
    }catch(_){ /* iOS Safari may not expose element fullscreen; CSS/PWA mode still works */ }
    return false;
  }

  async function exitNativeFullscreen(){
    try{
      if(document.fullscreenElement && document.exitFullscreen) await document.exitFullscreen();
      else if(document.webkitFullscreenElement && document.webkitExitFullscreen) document.webkitExitFullscreen();
    }catch(_){ }
  }

  function enterGameMode(title){
    document.body.classList.add('game-mode');
    $('gameModeBar').classList.remove('hidden');
    $('gameModeTitle').textContent=(title||'ZX SPECTRUM').toUpperCase();
    requestAnimationFrame(()=>window.scrollTo(0,0));
    scheduleFit();
  }

  function exitGameMode(){
    document.body.classList.remove('game-mode');
    $('gameModeBar').classList.add('hidden');
    exitNativeFullscreen();
    window.scrollTo(0,0);
    scheduleFit();
  }

  function selectControls(target){
    const tab=document.querySelector(`[data-target="${target}"]`);
    if(tab) tab.click();
  }

  function setAudio(on){
    audioEnabled=!!on;
    if(emu && emu.setAudioState) emu.setAudioState(audioEnabled);
    $('audioBtn').textContent=audioEnabled?'🔊 SOM':'🔇 SEM SOM';
    $('gameAudioBtn').textContent=audioEnabled?'🔊':'🔇';
  }

  function loadFileObject(file, title){
    if(!file || !requireEmu()) return;
    try{
      emu.loadLocalFile(file,{autoload:true});
      const shown=title || file.name || 'JOGO';
      setStatus('A CARREGAR • '+shown.toUpperCase());
      enterGameMode(shown);
      scheduleFit();
      setTimeout(()=>{ setStatus('EMULAÇÃO ATIVA • '+shown.toUpperCase()); scheduleFit(); },700);
    }catch(err){
      console.error(err);
      setStatus('ERRO AO ABRIR '+(file.name||'JOGO'),true);
    }
  }

  async function fetchArrayBuffer(url){
    const response=await fetch(url,{mode:'cors',cache:'force-cache'});
    if(!response.ok) throw new Error('HTTP '+response.status);
    return await response.arrayBuffer();
  }

  async function fetchGameCached(url){
    const cacheName='zx-spectrum-gamefiles-v5.8';
    try{
      if('caches' in window){
        const cache=await caches.open(cacheName);
        const hit=await cache.match(url);
        if(hit){
          const buf=await hit.arrayBuffer();
          if(buf.byteLength>1000) return buf;
        }
        const response=await fetch(url,{mode:'cors',cache:'no-cache'});
        if(!response.ok) throw new Error('HTTP '+response.status);
        await cache.put(url,response.clone());
        return await response.arrayBuffer();
      }
    }catch(err){
      console.warn('Cache/fetch direto indisponível para',url,err);
    }
    return await fetchArrayBuffer(url);
  }

  async function loadRebelstar(){
    if(!requireEmu()) return;
    $('machineSelect').value='48';
    applyModel();
    selectControls('keyboardControls');
    enterGameMode('Rebelstar — 1 Player');
    setStatus('A CARREGAR • REBELSTAR');
    try{
      const snapshot=await fetchGameCached(REBELSTAR_ARCHIVE);
      if(emu.stop) emu.stop();
      emu.loadFile('Rebelstar1P.z80',snapshot,{autoload:true});
      if(emu.start) emu.start();
      scheduleFit();
      setStatus('EMULAÇÃO ATIVA • REBELSTAR — 1 PLAYER');
      return;
    }catch(err){
      console.error('Falha ao carregar Rebelstar automaticamente',err);
      setStatus('REBELSTAR NÃO FOI OBTIDO • ESCOLHE UMA CÓPIA LOCAL',true);
      pendingLocalTitle='Rebelstar';
      exitGameMode();
      $('fileInput').click();
    }
  }

  async function loadChaos(count=2){
    chaosWizardCount=Math.max(2,Math.min(8,Number(count)||2));
    closeWizardPicker();
    if(!requireEmu()) return;
    $('machineSelect').value='48';
    applyModel();
    selectControls('gameControls');
    enterGameMode('Chaos: The Battle of Wizards');
    setStatus('A CARREGAR • CHAOS');

    let lastError=null;
    for(const url of [CHAOS_CDN,CHAOS_RAW]){
      try{
        const raw=await fetchArrayBuffer(url);
        const snapshot=patchChaosSetupPc(raw);
        if(emu.stop) emu.stop();
        emu.loadFile('Chaos.z80',snapshot,{autoload:true});
        if(emu.start) emu.start();
        scheduleFit();
        setStatus('CHAOS • A DEFINIR '+chaosWizardCount+' FEITICEIROS');
        // O snapshot é reposicionado no início da configuração. Só depois
        // enviamos a tecla escolhida; JSSpeccy 2 recebe keyCode legado.
        setTimeout(()=>{
          tapVirtualKey(String(chaosWizardCount),120);
          setStatus('CHAOS • '+chaosWizardCount+' FEITICEIROS • ESCOLHE O NÍVEL DOS ADVERSÁRIOS');
          scheduleFit();
        },350);
        return;
      }catch(err){
        lastError=err;
        console.warn('Falha ao carregar Chaos de',url,err);
      }
    }

    console.error(lastError);
    setStatus('CHAOS NÃO FOI OBTIDO • ESCOLHE UMA CÓPIA LOCAL',true);
    pendingLocalTitle='Chaos';
    exitGameMode();
    $('fileInput').click();
  }

  $('startBtn').addEventListener('click',()=>{
    startEmulator();
  });
  $('retryBtn').addEventListener('click',()=>location.reload());

  $('openBtn').addEventListener('click',()=>{
    if(requireEmu()){
      pendingLocalTitle='';
      $('fileInput').click();
    }
  });

  $('importBtn').addEventListener('click',()=>{
    $('libraryInput').click();
  });

  $('libraryInput').addEventListener('change',async e=>{
    await addFilesToLibrary(e.target.files);
    e.target.value='';
  });

  $('gameSearch').addEventListener('input',e=>renderLibrary(e.target.value));

  $('fileInput').addEventListener('change',e=>{
    const file=e.target.files && e.target.files[0];
    if(file){
      const title=pendingLocalTitle || file.name.replace(/\.(tap|tzx|sna|z80)$/i,'');
      pendingLocalTitle='';
      loadFileObject(file,title);
    }
    e.target.value='';
  });

  $('machineSelect').addEventListener('change',()=>{
    if(requireEmu()){
      applyModel();
      setStatus('MODELO • '+($('machineSelect').value==='48'?'SPECTRUM 48K':'SPECTRUM 128K'));
    }
  });

  $('runBtn').addEventListener('click',()=>{ if(requireEmu() && emu.start) { emu.start(); setStatus('EMULAÇÃO A CORRER'); } });
  $('pauseBtn').addEventListener('click',()=>{ if(emu && emu.stop) { emu.stop(); setStatus('PAUSA'); } });
  $('resetBtn').addEventListener('click',()=>{ if(requireEmu() && emu.reset) { emu.reset(); setStatus('RESET'); } });
  $('audioBtn').addEventListener('click',()=>{ if(requireEmu()) { setAudio(!audioEnabled); setStatus(audioEnabled?'SOM ATIVO':'SOM DESATIVADO'); } });
  $('gameAudioBtn').addEventListener('click',()=>{ if(requireEmu()) setAudio(!audioEnabled); });

  $('fullscreenBtn').addEventListener('click',()=>requestImmersive());
  $('gameFullscreenBtn').addEventListener('click',()=>requestImmersive());
  $('menuBtn').addEventListener('click',exitGameMode);

  $('chaosBtn').addEventListener('click',openWizardPicker);
  $('wizardCancel').addEventListener('click',closeWizardPicker);
  document.querySelectorAll('[data-wizards]').forEach(btn=>btn.addEventListener('click',()=>loadChaos(btn.dataset.wizards)));
  $('wizardPicker').addEventListener('click',e=>{ if(e.target===$('wizardPicker')) closeWizardPicker(); });
  $('rebelstarBtn').addEventListener('click',loadRebelstar);

  document.querySelectorAll('.tab').forEach(t=>t.addEventListener('click',()=>{
    document.querySelectorAll('.tab').forEach(x=>x.classList.toggle('active',x===t));
    document.querySelectorAll('.pane').forEach(p=>p.classList.toggle('active',p.id===t.dataset.target));
  }));

  document.addEventListener('keydown',e=>{
    if(e.key==='Escape' && document.body.classList.contains('game-mode')) exitGameMode();
  });

  window.addEventListener('resize',scheduleFit,{passive:true});
  window.addEventListener('orientationchange',()=>setTimeout(scheduleFit,180),{passive:true});

  buildKeyboard();
  initVirtualKeys();
  setAudio(true);

  renderLibrary();

  if('serviceWorker' in navigator){
    window.addEventListener('load',()=>navigator.serviceWorker.register('./sw.js?v=58').catch(()=>{}));
  }
})();
