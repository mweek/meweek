// Запис прикладу: VID=<папка фільму> node record.js
const path=require('path');
const {start}=require(process.env.SKILL?path.join(process.env.SKILL,'scripts/recorder.js'):'../scripts/recorder.js');
start(async({page,scene})=>{
  const p=await page(); await p.goto('file://'+path.join(__dirname,'page.html'));
  const s=scene('s1'); s.use(p);
  s.note('Список заметок'); await s.cap(0); await s.mark(p.locator('#l'));
  s.note('Нова нотатка: кнопка, текст'); await s.click(p.locator('#add')); await s.type(p.locator('#t'),'Купить билеты');
  s.note('Зберегти'); await s.click(p.getByRole('button',{name:'Сохранить'})); await s.mark(p.locator('li').first());
  s.done();
});
