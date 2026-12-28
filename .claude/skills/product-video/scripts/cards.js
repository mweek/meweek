// Титри й написи. cards.js parts — шапки вікон і субтитри (PNG); cards.js card open,c1,end [секунди] — титри (або окремі кадри для перевірки)
// Свій титр: файл cards/<ім'я>.html у папці фільму. Анімації — звичайний CSS; {{s0}}, {{s1}}… — початок реплік титру,
// {{назва}} — мітка з config.json cards.<ім'я>.cues, {{len}} — довжина, {{ch1}}… — назви розділів, {{logo}} — логотип.
const {chromium}=require('playwright'),fs=require('fs'),path=require('path'),{spawn}=require('child_process');
const VID=path.resolve(process.env.VID||'.'),P=(...a)=>path.join(VID,...a);
const CFG=JSON.parse(fs.readFileSync(P('config.json'),'utf8')),D=JSON.parse(fs.readFileSync(P('out','timeline.json'),'utf8')),FPS=60;
const C={bg:'#1E4D3A',text:'#FFFFFF',muted:'#CFE9DC',accent:'#8FE0B8',ring:'#1F8A5B',bar:'#22261F',...(CFG.colors||{})},KIND=CFG.kinds||{};
const esc=s=>String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;');
const fonts=(CFG.fonts||[]).map(f=>`@font-face{font-family:Film;font-weight:${f.weight||'400 700'};src:url(data:font/woff2;base64,${fs.readFileSync(P(f.file)).toString('base64')})${f.range?`;unicode-range:${f.range}`:''}}`).join('');
const css=`${fonts}*{margin:0;box-sizing:border-box}body{font-family:Film,Inter,"Segoe UI",system-ui,sans-serif;font-feature-settings:"tnum";color:${C.text}}`;
const logo=CFG.logo?fs.readFileSync(P(CFG.logo),'utf8'):'';
const cap='display:inline-block;background:rgba(17,20,17,.9);color:#fff;border-radius:20px;padding:17px 36px 19px;font-size:47px;line-height:1.2;font-weight:500;white-space:nowrap';
const A=(n,t,l=.6,e='cubic-bezier(.2,.7,.2,1)')=>`animation:${n} ${l}s ${e} ${(+t).toFixed(3)}s both`;
const base=`body{background:${C.bg};width:2560px;height:1440px;overflow:hidden;position:relative}@keyframes in{from{opacity:0;transform:translateY(34px)}to{opacity:1;transform:none}}@keyframes out{from{opacity:1}to{opacity:0}}@keyframes fade{from{opacity:0}to{opacity:1}}@keyframes grow{from{transform:scaleX(0)}to{transform:scaleX(1)}}.full{position:absolute;inset:0}`;

async function parts(){
  const b=await chromium.launch(),p=await b.newPage({viewport:{width:1600,height:200},deviceScaleFactor:3});fs.mkdirSync(P('ui'),{recursive:true});
  await p.setContent(`<style>${css}.bar{width:1600px;height:42px;background:${C.bar};color:#fff;display:flex;align-items:center;padding:0 18px;position:relative;font-size:15px;font-weight:500}.dots{display:flex;gap:8px}.dots i{width:11px;height:11px;border-radius:50%;background:#ffffff33}.addr{position:absolute;left:50%;transform:translateX(-50%);height:28px;padding:0 18px;border-radius:8px;background:#ffffff1a;display:flex;align-items:center;gap:10px;min-width:420px;justify-content:center;white-space:nowrap}.addr i{width:9px;height:9px;border-radius:50%}.t{margin-left:auto;color:#ffffffc0}</style><div id=r></div>`);await p.evaluate(()=>document.fonts.ready);
  for(const [k,kind,title,ch] of D.bars){await p.evaluate(x=>document.getElementById('r').innerHTML=x,`<div class="bar"><span class="dots"><i></i><i></i><i></i></span><span class="addr"><i style="background:${KIND[kind]||C.accent}"></i>${esc(title)}</span><span class="t">${esc(ch)}</span></div>`);await p.locator('.bar').screenshot({path:P('ui',k+'.png')});}
  const q=await b.newPage({viewport:{width:2560,height:200}});await q.setContent(`<style>${css}body{background:transparent}</style><div id=r></div>`);await q.evaluate(()=>document.fonts.ready);let mx=0;
  for(const [k,tx] of D.caps){await q.evaluate(x=>document.getElementById('r').innerHTML=x,`<span id=c style="${cap}">${esc(tx)}</span>`);const w=(await q.locator('#c').boundingBox()).width;mx=Math.max(mx,w);if(w>2200)console.log('ЗАДОВГИЙ СУБТИТР',Math.round(w),tx);await q.locator('#c').screenshot({path:P('ui',k+'.png'),omitBackground:true});}
  console.log('шапок',D.bars.length,'субтитрів',D.caps.length,'найширший',Math.round(mx),'з 2200');await b.close();
}
function card(n){
  const c=D.cards[n],E=c.len,I=CFG.cards&&CFG.cards[n]||{},ch=CFG.chapters||[],N=ch.length;
  const wrap=(x,html)=>`<style>${css}${base}${x}</style><div class="full" style="${A('out',E-.3,.28,'ease-in')}">${html}</div>${(c.subs||[]).map(([a,z,t])=>`<div style="position:absolute;left:0;right:0;bottom:78px;text-align:center;${A('fade',a,.12)}"><span style="${cap};${A('out',z-.12,.12)}">${esc(t)}</span></div>`).join('')}`;
  const own=P('cards',n+'.html');
  if(fs.existsSync(own)){const v={len:E,logo,...Object.fromEntries((c.starts||[]).map((t,i)=>['s'+i,t])),...Object.fromEntries(ch.map((t,i)=>['ch'+(i+1),esc(t)])),...(c.cues||{})};
    return wrap('',fs.readFileSync(own,'utf8').replace(/\{\{\s*([^\s{}]+)\s*\}\}/g,(m,k)=>{if(!(k in v))throw new Error(`${n}.html: немає значення {{${k}}}`);return v[k];}));}
  if(/^c\d+$/.test(n)){const i=+n.slice(1);return wrap(`.x{position:absolute;left:220px;top:50%;transform:translateY(-54%)}.n{font-size:52px;font-weight:500;color:${C.accent}}.h{font-size:156px;font-weight:700;line-height:1.06;letter-spacing:-.025em;max-width:2000px;margin-top:26px;text-wrap:balance}.st{position:absolute;left:220px;right:220px;bottom:300px;display:flex;gap:18px}.st b{flex:1;height:10px;border-radius:5px;background:#ffffff2e;overflow:hidden}.st b i{display:block;height:100%;background:${C.accent};transform-origin:left}`,
    `<div class="x"><div class="n" style="${A('in',.05)}">${esc((CFG.step_label||'Шаг {i} из {n}').replace('{i}',i).replace('{n}',N))}</div><div class="h" style="${A('in',.13)}">${esc(ch[i-1])}</div></div><div class="st">${ch.map((_,j)=>`<b>${j+1<i?'<i></i>':j+1===i?`<i style="${A('grow',.35,.8,'cubic-bezier(.4,0,.2,1)')}"></i>`:''}</b>`).join('')}</div>`);}
  if(I.counter!=null)return wrap(`.k{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;padding-bottom:120px}.v{font-size:330px;font-weight:700;letter-spacing:-.03em;line-height:1}.p{font-size:56px;color:${C.muted};margin-top:34px}`,`<div class="k"><div class="v" id="cnt" data-to="${I.counter}" data-t0=".25" data-t1="${(E-.75).toFixed(2)}" style="${A('in',0,.35)}">0:00</div><div class="p" style="${A('in',.08,.35)}">${esc(I.caption||'')}</div></div>`);
  // простий титр: логотип, великі рядки (big), дрібний підпис (small)
  const big=I.big||[CFG.title],s=c.starts||[];return wrap(`.x{position:absolute;left:220px;right:220px;top:50%;transform:translateY(-56%)}.x svg{width:170px;height:170px;color:${C.accent}}.h{font-size:150px;font-weight:700;line-height:1.08;letter-spacing:-.025em;margin-top:40px;text-wrap:balance}.p{font-size:46px;color:${C.muted};margin-top:56px}`,
    `<div class="x"><div style="${A('in',.05)}">${logo}</div><div class="h">${big.map((t,i)=>`<div style="${A('in',(c.cues&&c.cues['big'+i])??s[i]??.2+i*.5)}${i&&i===big.length-1?`;color:${C.accent}`:''}">${esc(t)}</div>`).join('')}</div>${I.small?`<div class="p" style="${A('in',(s[0]||.2)+.9)}">${esc(I.small)}</div>`:''}</div>`);
}
async function render(n,stills){
  const N=Math.round(D.cards[n].len*FPS),b=await chromium.launch(),p=await b.newPage({viewport:{width:2560,height:1440}});await p.setContent(card(n));await p.evaluate(()=>document.fonts.ready);
  const R=await p.evaluate(()=>{window.__a=document.getAnimations();for(const a of __a)a.pause();const c=document.getElementById('cnt'),r=__a.map(a=>{const t=a.effect.getComputedTiming();return[t.delay,t.delay+t.duration*(t.iterations===Infinity?1e6:t.iterations)]});if(c)r.push([+c.dataset.t0*1e3,+c.dataset.t1*1e3]);return r;});
  const seek=t=>p.evaluate(t=>{for(const a of __a)a.currentTime=t*1e3;const c=document.getElementById('cnt');if(c){const u=Math.max(0,Math.min(1,(t-c.dataset.t0)/(c.dataset.t1-c.dataset.t0))),s=Math.round(u*c.dataset.to);c.textContent=Math.floor(s/60)+':'+String(s%60).padStart(2,'0');}},t);
  if(stills){fs.mkdirSync(P('sheets'),{recursive:true});for(const t of stills.split(',')){await seek(+t);await p.screenshot({path:P('sheets',`card-${n}-${t}.png`)});}await b.close();return;}
  fs.mkdirSync(P('out'),{recursive:true});
  const ff=spawn('ffmpeg',['-y','-loglevel','error','-f','image2pipe','-c:v','png','-framerate',''+FPS,'-i','-','-vf','scale=out_color_matrix=bt709:out_range=tv,format=yuv420p','-c:v','libx264','-preset','medium','-crf','15','-threads','2','-colorspace','bt709','-color_primaries','bt709','-color_trc','bt709','-g','120','-video_track_timescale','15360',P('out',n+'.mp4')],{stdio:['pipe','inherit','inherit']});
  let buf=null,k=0;for(let i=0;i<N;i++){const t=i/FPS*1e3;if(!buf||R.some(([a,z])=>t>=a-17&&t<=z+17)){await seek(i/FPS);buf=await p.screenshot({type:'png'});k++;}if(!ff.stdin.write(buf))await new Promise(r=>ff.stdin.once('drain',r));}
  ff.stdin.end();const code=await new Promise(r=>ff.on('close',r));await b.close();if(code)throw new Error('ffmpeg '+code);console.log('титр',n,'кадрів',N,'намальовано',k);
}
(async()=>{if(process.argv[2]==='parts')await parts();else for(const n of process.argv[3].split(','))await render(n,process.argv[4]);})().catch(e=>{console.error('ПОМИЛКА',e.message);process.exit(1);});
