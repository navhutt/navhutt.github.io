// Private household connector. Serve only behind HTTPS; default bind is loopback.
import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {randomBytes,createHash,timingSafeEqual} from 'node:crypto';
import {adapter,SdmError} from './sdm.mjs';
const env=process.env,host=env.HOST||'127.0.0.1',port=Number(env.PORT||8080),origin=new URL(env.HOME_ORIGIN||'http://127.0.0.1:8080');
if(origin.pathname!=='/'||origin.search||origin.hash||!['http:','https:'].includes(origin.protocol))throw Error('HOME_ORIGIN must be an HTTP(S) origin only');
if(origin.protocol!=='https:'&&(!['127.0.0.1','localhost','::1'].includes(host)||!['127.0.0.1','localhost','[::1]'].includes(origin.hostname)))throw Error('Remote deployments require HTTPS at a trusted reverse proxy');
let accounts=JSON.parse(env.FAMILY_HOME_ACCOUNTS||'{}');
const hash=s=>createHash('sha256').update(s).digest();
const users=Object.entries(accounts).map(([u,p])=>{if(!/^[a-zA-Z0-9_-]{1,48}$/.test(u)||typeof p!=='string'||p.length<24)throw Error('Use distinct account names and random passwords of 24+ characters');return {u,hash:hash(u+':'+p)}});
if(!users.length)throw Error('FAMILY_HOME_ACCOUNTS must contain at least one household user');
accounts=null;
const sdm=adapter({projectId:env.SDM_PROJECT_ID,clientId:env.SDM_CLIENT_ID,clientSecret:env.SDM_CLIENT_SECRET,refreshToken:env.SDM_REFRESH_TOKEN});
const page=(await readFile(new URL('./index.html',import.meta.url),'utf8')).replace('data-mode="demo"','data-mode="live"');
const failures=new Map(),lastCommand=new Map(),cameraSessions=new Map(),commandBusy=new Set(),cameraBusy=new Set();
const COOKIE_FREE_HEADERS={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','X-Frame-Options':'DENY','Content-Security-Policy':"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self' stun:; media-src 'self' blob:; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"};
function json(res,status,value){res.writeHead(status,{...COOKIE_FREE_HEADERS,'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(value))}
function auth(req){const val=req.headers.authorization;if(typeof val!=='string'||!val.startsWith('Basic ')||val.length>4096)return null;let supplied;try{supplied=Buffer.from(val.slice(6),'base64').toString('utf8')}catch{return null}let digest=hash(supplied),match=null;for(const user of users)if(timingSafeEqual(digest,user.hash))match=user.u;return match}
function lowRate(req){let ip=req.socket.remoteAddress||'unknown',now=Date.now(),r=failures.get(ip);if(!r||now-r.time>60_000){r={time:now,count:0};failures.set(ip,r)}r.count++;return r.count<=10}
function limitCommand(user){let now=Date.now(),prev=lastCommand.get(user)||0;if(now-prev<1500)throw new SdmError('Please wait briefly before another device command',429);lastCommand.set(user,now)}
async function body(req){if(!req.headers['content-type']?.startsWith('application/json'))throw new SdmError('JSON required',415);let s='',n=0;for await(const x of req){n+=x.length;if(n>100_000)throw new SdmError('Request too large',413);s+=x.toString('utf8')}try{let v=JSON.parse(s);if(!v||typeof v!=='object'||Array.isArray(v))throw Error();return v}catch{throw new SdmError('Invalid JSON')}}
async function stop(user,sessionId){let v=cameraSessions.get(user);if(!v||v.id!==sessionId)return;cameraSessions.delete(user);clearTimeout(v.timer);try{await sdm.stopCamera(v.device,v.mediaSessionId)}catch{/* Stream expires at Google even if stop fails. */}}
const server=http.createServer(async(req,res)=>{try{
 const user=auth(req);if(!user){if(!lowRate(req)){json(res,429,{error:'Too many authentication attempts'});return}res.writeHead(401,{...COOKIE_FREE_HEADERS,'WWW-Authenticate':'Basic realm="JNAI private household", charset="UTF-8"','Content-Type':'text/plain; charset=utf-8'});res.end('Household authentication required');return}
 const u=new URL(req.url,origin);if(req.method==='GET'&&u.pathname==='/'){res.writeHead(200,{...COOKIE_FREE_HEADERS,'Content-Type':'text/html; charset=utf-8'});res.end(page);return}
 if(req.method==='GET'&&u.pathname==='/api/devices'){json(res,200,{devices:await sdm.list()});return}
 if(req.method!=='POST'){json(res,404,{error:'Not found'});return}
 // Basic auth is sent automatically by browsers; require same-origin POSTs to prevent CSRF.
 if(req.headers.origin!==origin.origin){json(res,403,{error:'Untrusted request origin'});return}
 const input=await body(req);
 if(u.pathname==='/api/thermostat'){limitCommand(user);if(commandBusy.has(input.id))throw new SdmError('Thermostat is already processing a request',409);commandBusy.add(input.id);try{json(res,200,await sdm.thermostat(input))}finally{commandBusy.delete(input.id)}return}
 if(u.pathname==='/api/camera/start'){limitCommand(user);if(cameraBusy.has(user))throw new SdmError('Camera request already in progress',409);cameraBusy.add(user);try{let old=cameraSessions.get(user);if(old)await stop(user,old.id);let answer=await sdm.startCamera(input.id,input.offerSdp),id=randomBytes(24).toString('hex'),ms=Math.max(1000,Math.min(5*60*1000,Date.parse(answer.expiresAt)-Date.now())),timer=setTimeout(()=>{stop(user,id).catch(()=>{})},ms);timer.unref();cameraSessions.set(user,{id,device:input.id,mediaSessionId:answer.mediaSessionId,timer});json(res,200,{sessionId:id,answerSdp:answer.answerSdp,expiresAt:answer.expiresAt})}finally{cameraBusy.delete(user)}return}
 if(u.pathname==='/api/camera/stop'){if(typeof input.sessionId!=='string')throw new SdmError('Session ID required');await stop(user,input.sessionId);json(res,200,{stopped:true});return}
 json(res,404,{error:'Not found'});
 }catch(e){json(res,e instanceof SdmError?e.status:502,{error:e instanceof SdmError?e.message:'Private connector could not complete the request'});}
});
setInterval(()=>{let now=Date.now();for(let [ip,r] of failures)if(now-r.time>60_000)failures.delete(ip)},60_000).unref();
server.listen(port,host,()=>console.log('Private Home Control listening on '+host+':'+port+' · public origin '+origin.origin));
