const CACHE='zx-spectrum-emulator-v5.8.0';
const LOCAL=['./','./index.html','./styles.css?v=58','./app.js?v=58','./manifest.webmanifest?v=58','./icons/icon-180.png','./icons/icon-192.png','./icons/icon-512.png'];
const REMOTE=[
  'https://jsspeccy.zxdemo.org/v2/jdataview.js',
  'https://jsspeccy.zxdemo.org/v2/jsspeccy-core.min.js',
  'https://cdn.jsdelivr.net/gh/lewster32/chaos-disassembly@master/sources/chaos.z80',
  'https://archive.org/download/zx_Rebel_Star_1_Player_1986_Firebird_Software/Rebel_Star_1_Player_1986_Firebird_Software.z80'
];
self.addEventListener('install',event=>{
  event.waitUntil((async()=>{
    const cache=await caches.open(CACHE);
    await cache.addAll(LOCAL);
    await Promise.allSettled(REMOTE.map(url=>cache.add(url)));
    await self.skipWaiting();
  })());
});
self.addEventListener('activate',event=>{
  event.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim()));
});
self.addEventListener('fetch',event=>{
  if(event.request.method!=='GET') return;
  const req=event.request;
  if(req.mode==='navigate'){
    event.respondWith(fetch(req).then(resp=>{
      const copy=resp.clone(); caches.open(CACHE).then(c=>c.put(req,copy)).catch(()=>{}); return resp;
    }).catch(()=>caches.match(req).then(x=>x||caches.match('./index.html'))));
    return;
  }
  event.respondWith(caches.match(req).then(hit=>hit||fetch(req).then(resp=>{
    if(resp && (resp.ok || resp.type==='opaque')){
      const copy=resp.clone(); caches.open(CACHE).then(c=>c.put(req,copy)).catch(()=>{});
    }
    return resp;
  })));
});
