// Запис справжніх кроків у браузері: кожен стан сторінки — окремий кадр 3x (4800×2340), курсор домальовує монтаж.
// Використання (record.js у папці фільму):
//   const {start}=require('<навичка>/scripts/recorder.js');
//   start(async({page,scene})=>{ const p=await page(); const s=scene('s1'); s.use(p); ...; s.done(); });
const {chromium}=require('playwright'), fs=require('fs'), path=require('path');
const VID=path.resolve(process.env.VID||'.'), VIEW={width:1600,height:780};

class Scene{
  constructor(id){this.dir=path.join(VID,'rec',id);this.id=id;this.ev=[];this.n=0;fs.rmSync(this.dir,{recursive:true,force:true});fs.mkdirSync(this.dir,{recursive:true});}
  // показати сторінку: у plan.py кожному use() відповідає рядок у WINDOWS
  use(page){this.p=page;this.ev.push({t:'place'});}
  // межа репліки: далі йдуть кадри, які диктор пояснює цим реченням
  note(text){this.ev.push({t:'note',text});}
  async cap(fade=.14){const f=String(this.n++).padStart(3,'0')+'.png';await this.p.screenshot({path:path.join(this.dir,f),animations:'disabled',caret:'initial'});this.ev.push({t:'img',f,fade});}
  // видима частина елемента; якщо довелося гортати сторінку, це окремий кадр
  async box(l){
    l=l.locator('visible=true').first();await l.waitFor();const b0=await l.boundingBox();await l.scrollIntoViewIfNeeded().catch(()=>{});
    await l.evaluate(e=>{const r=e.getBoundingClientRect(),h=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);if(!h||!(e.contains(h)||(h.contains(e)&&h.tagName==='LABEL')))e.scrollIntoView({block:'center'});}).catch(()=>{});
    await this.p.waitForTimeout(60);const b=await l.boundingBox();if(!b)throw new Error('елемент не видно');
    if(b0&&Math.abs(b0.y-b.y)+Math.abs(b0.x-b.x)>3)await this.cap(.22);
    return b;
  }
  async move(l,dx=.5,dy=.5){const b=await this.box(l),x=b.x+b.width*dx,y=b.y+b.height*dy;this.ev.push({t:'move',x,y,b:[b.x,b.y,b.width,b.height].map(Math.round)});await this.p.mouse.move(x,y);await this.p.waitForTimeout(110);await this.cap(.1);return [x,y];}
  // after — що зачекати після кліку (відповідь сервера, поява вікна)
  async click(l,{wait=450,dx,dy,after}={}){const [x,y]=await this.move(l,dx,dy);this.ev.push({t:'click',x,y});await this.p.mouse.click(x,y);if(after)await after();await this.p.waitForTimeout(wait);await this.cap();}
  async type(l,text,{step=1,click=true}={}){if(click)await this.click(l,{wait:120});for(let i=0;i<text.length;i+=step){await this.p.keyboard.type(text.slice(i,i+step));await this.p.waitForTimeout(25);await this.cap(0);this.ev.push({t:'hold',s:.05*step});}}
  // координати елемента для plan.py (підсвітка, наближення)
  async mark(l){const b=await this.box(l);this.ev.push({t:'rect',b:[b.x,b.y,b.width,b.height].map(Math.round)});}
  done(){fs.writeFileSync(path.join(this.dir,'ev.json'),JSON.stringify({id:this.id,ev:this.ev}));console.log(this.id,'готово, кадрів',this.n);}
}
async function start(run,{args=[],context={}}={}){
  const b=await chromium.launch({args});
  const page=async(o={})=>{const c=await b.newContext({viewport:VIEW,deviceScaleFactor:3,acceptDownloads:true,...context,...o});const p=await c.newPage();p.setDefaultTimeout(9000);return p;};
  try{await run({browser:b,page,scene:id=>new Scene(id),VID});}
  catch(e){console.error('ПОМИЛКА ЗАПИСУ',e.message);process.exitCode=1;}
  finally{await b.close();}
}
module.exports={start,Scene};
