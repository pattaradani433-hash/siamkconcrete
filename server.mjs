import http from 'node:http';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const storeDir = process.env.DATA_DIR || path.join(root, 'data');
const storeFile = path.join(storeDir, 'requests.json');
const port = Number(process.env.PORT || 4173);
const password = process.env.ADMIN_PASSWORD || '';
const sessions = new Map();
const limits = new Map();
let writes = Promise.resolve();
function transact(fn){ const next=writes.then(fn,fn); writes=next.catch(()=>{}); return next; }
const statuses = ['ใหม่', 'กำลังติดต่อ', 'ส่งใบเสนอราคา', 'เสร็จสิ้น'];
const mime = { '.html':'text/html; charset=utf-8','.jpg':'image/jpeg','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.svg':'image/svg+xml' };
const hash = value => createHash('sha256').update(value).digest();
const safeEqual = (a,b) => { const x=hash(a), y=hash(b); return timingSafeEqual(x,y); };
async function all(){ try { const d=JSON.parse(await readFile(storeFile,'utf8')); return Array.isArray(d)?d:[]; } catch { return []; } }
async function save(items){ await mkdir(storeDir,{recursive:true}); await writeFile(storeFile,JSON.stringify(items,null,2),'utf8'); }
function send(res,status,payload,headers={}) { res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',...headers}); res.end(JSON.stringify(payload)); }
function cookie(req,name){ return (req.headers.cookie||'').split(';').map(v=>v.trim()).find(v=>v.startsWith(name+'='))?.slice(name.length+1)||''; }
function authed(req){ const token=cookie(req,'sk_admin'); const expiry=sessions.get(token); if(!token||!expiry||expiry<Date.now()){sessions.delete(token);return false;} return true; }
async function body(req){ let text=''; for await(const part of req){text+=part;if(text.length>20000)throw new Error('ใหญ่เกินไป');} return JSON.parse(text||'{}'); }
function rateLimited(key){ const now=Date.now(); const prev=limits.get(key)||[]; const recent=prev.filter(t=>now-t<60000); if(recent.length>=5)return true; recent.push(now); limits.set(key,recent); return false; }
const server=http.createServer(async(req,res)=>{
  const url=new URL(req.url,'http://localhost');
  try {
    if(url.pathname==='/api/health'&&req.method==='GET') return send(res,200,{ok:true});
    if(url.pathname==='/api/requests'&&req.method==='POST'){
      const ip=req.socket.remoteAddress||'unknown'; if(rateLimited(ip))return send(res,429,{error:'ส่งคำขอบ่อยเกินไป กรุณารอสักครู่'});
      const x=await body(req); const name=String(x.name||'').trim().slice(0,120), phone=String(x.phone||'').replace(/[\s()-]/g,'');
      const province=String(x.province||'').trim().slice(0,80), district=String(x.district||'').trim().slice(0,80);
      if(name.length<2||!/^0\d{8,9}$/.test(phone)||province.length<2||district.length<2) return send(res,400,{error:'กรุณาตรวจชื่อ เบอร์โทร จังหวัด และอำเภอให้ครบ'});
      let quoteItems=[];if(x.items!=null){if(!Array.isArray(x.items)||x.items.length>40)return send(res,400,{error:'จำนวนรายการไม่ถูกต้อง'});quoteItems=x.items.map(row=>{const description=String(row.description||'').trim().slice(0,240),quantity=Number(row.quantity);if(!description||!Number.isFinite(quantity)||quantity<=0||quantity>100000)return null;return{description,quantity}});if(quoteItems.some(row=>row===null))return send(res,400,{error:'ตรวจสอบรายละเอียดและปริมาณแต่ละรายการอีกครั้ง'});}
      const volume=x.volume===''||x.volume==null?(quoteItems.length?quoteItems.reduce((sum,row)=>sum+row.quantity,0):null):Number(x.volume); if(volume!==null&&(!Number.isFinite(volume)||volume<=0||volume>100000))return send(res,400,{error:'ปริมาณต้องมากกว่า 0'});
      const date=String(x.date||''); if(date&&!/^\d{4}-\d{2}-\d{2}$/.test(date))return send(res,400,{error:'รูปแบบวันที่ไม่ถูกต้อง'});
      if(date&&date<new Date(Date.now()+7*60*60*1000).toISOString().slice(0,10))return send(res,400,{error:'วันที่ต้องการใช้ต้องไม่ใช่วันที่ผ่านมาแล้ว'});
      if(x.consent!==true)return send(res,400,{error:'กรุณายินยอมให้ใช้ข้อมูลเพื่อติดต่อกลับก่อนส่งคำขอ'});
      let calculation=null;if(x.calculation&&typeof x.calculation==='object'){const c=x.calculation;calculation={length:Number(c.length),width:Number(c.width),thicknessCm:Number(c.thicknessCm),allowancePercent:Number(c.allowancePercent)};if(!Object.values(calculation).every(Number.isFinite)||calculation.length<=0||calculation.width<=0||calculation.thicknessCm<=0||calculation.allowancePercent<0||calculation.allowancePercent>15)return send(res,400,{error:'ตรวจสอบขนาดพื้นที่และปริมาณเผื่ออีกครั้ง'});}
      const item={id:'SK-'+Date.now().toString(36).toUpperCase()+'-'+randomBytes(2).toString('hex').toUpperCase(),created:new Date().toISOString(),consentAt:new Date().toISOString(),job:String(x.project||x.job||'').slice(0,180),spec:String(x.spec||(quoteItems.map(row=>row.description).join(' / '))).slice(0,600),items:quoteItems,reference:String(x.reference||'').slice(0,80),address:String(x.address||'').slice(0,1000),taxId:String(x.taxId||'').slice(0,20),notes:String(x.notes||'').slice(0,1000),volume,calculation,province,district,date,site:String(x.site||'').slice(0,1000),name,phone,channel:String(x.channel||'โทรศัพท์').slice(0,80),status:'ใหม่'};
      await transact(async()=>{const items=await all();items.unshift(item);await save(items)}); return send(res,201,{ok:true,id:item.id});
    }
    if(url.pathname==='/api/login'&&req.method==='POST'){
      if(!password)return send(res,503,{error:'ยังไม่ได้ตั้งรหัสผ่าน Admin ดูวิธีเริ่มระบบใน README'});
      if(rateLimited(req.socket.remoteAddress||'unknown'))return send(res,429,{error:'ลองเข้าสู่ระบบบ่อยเกินไป'});
      const x=await body(req); if(!safeEqual(String(x.password||''),password))return send(res,401,{error:'รหัสผ่านไม่ถูกต้อง'});
      const token=randomBytes(32).toString('base64url'); sessions.set(token,Date.now()+8*60*60*1000);
      return send(res,200,{ok:true},{'Set-Cookie':`sk_admin=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=28800`});
    }
    if(url.pathname==='/api/logout'&&req.method==='POST'){ sessions.delete(cookie(req,'sk_admin')); return send(res,200,{ok:true},{'Set-Cookie':'sk_admin=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0'}); }
    if(url.pathname.startsWith('/api/admin/')){
      if(!authed(req))return send(res,401,{error:'กรุณาเข้าสู่ระบบใหม่'});
      if(url.pathname==='/api/admin/requests'&&req.method==='GET')return send(res,200,{requests:await all()});
      const match=url.pathname.match(/^\/api\/admin\/requests\/([A-Za-z0-9-]+)$/);
      if(match&&req.method==='PATCH'){
        const x=await body(req); if(!statuses.includes(x.status))return send(res,400,{error:'สถานะไม่ถูกต้อง'});
        const items=await all(), item=items.find(i=>i.id===match[1]); if(!item)return send(res,404,{error:'ไม่พบคำขอ'});
        await transact(async()=>{const current=await all(),target=current.find(i=>i.id===match[1]);if(!target)throw new Error('missing');target.status=x.status;target.updated=new Date().toISOString();await save(current)}); return send(res,200,{ok:true});
      }
      return send(res,404,{error:'ไม่พบ API'});
    }
    if(req.method!=='GET'&&req.method!=='HEAD')return send(res,405,{error:'Method not allowed'});
    const rel=decodeURIComponent(url.pathname==='/'?'/index.html':url.pathname);
    const target=path.resolve(root,'.'+rel); if(!target.startsWith(root+path.sep))return send(res,403,{error:'Forbidden'});
    const data=await readFile(target); res.writeHead(200,{'Content-Type':mime[path.extname(target)]||'application/octet-stream','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'same-origin'}); res.end(req.method==='HEAD'?undefined:data);
  } catch(err){ if(!res.headersSent)send(res,400,{error:err instanceof SyntaxError?'ข้อมูลคำขอไม่ถูกต้อง':'ระบบขัดข้อง กรุณาลองใหม่'}); else res.destroy(); }
});
server.listen(port,'127.0.0.1',()=>console.log(`Siam K prototype: http://localhost:${port}`));
