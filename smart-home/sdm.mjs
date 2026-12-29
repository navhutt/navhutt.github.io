// Google Smart Device Management adapter. All credentials stay server-side.
const API='https://smartdevicemanagement.googleapis.com/v1/';
const TOKEN='https://oauth2.googleapis.com/token';
const prefix='sdm.devices.traits.';
const finite=v=>typeof v==='number'&&Number.isFinite(v);
const f=c=>finite(c)?Math.round((c*9/5+32)*10)/10:null;
const c=f=>Math.round((f-32)*5/9*100)/100;
export class SdmError extends Error{constructor(message,status=400){super(message);this.status=status}}
export function normalizeDevice(d){
 const t=d.traits||{},type=String(d.type||'').split('.').pop(),temp=t[prefix+'Temperature']||{},humidity=t[prefix+'Humidity']||{},mode=t[prefix+'ThermostatMode']||{},set=t[prefix+'ThermostatTemperatureSetpoint']||{},eco=t[prefix+'ThermostatEco']||{},hvac=t[prefix+'ThermostatHvac']||{},camera=t[prefix+'CameraLiveStream']||{},connect=t[prefix+'Connectivity']||{},info=t[prefix+'Info']||{};
 return {id:String(d.name||'').split('/').pop(),type,label:info.customName||d.parentRelations?.[0]?.displayName||type,online:connect.status?connect.status==='ONLINE':null,temperatureF:f(temp.ambientTemperatureCelsius),humidity:finite(humidity.ambientHumidityPercent)?humidity.ambientHumidityPercent:null,mode:mode.mode||null,availableModes:Array.isArray(mode.availableModes)?mode.availableModes:[],hvac:hvac.status||null,heatF:f(set.heatCelsius),coolF:f(set.coolCelsius),eco:!!eco.mode&&eco.mode!=='OFF',webrtc:Array.isArray(camera.supportedProtocols)&&camera.supportedProtocols.includes('WEB_RTC')};
}
export function thermostatPlan(device,input){
 if(device.type!=='THERMOSTAT')throw new SdmError('Device is not a thermostat');
 if(device.online===false)throw new SdmError('Thermostat is offline',409);
 const {mode,heatF,coolF,confirmed}=input;
 if(confirmed!==true)throw new SdmError('Explicit confirmation required');
 if(!['HEAT','COOL','HEATCOOL'].includes(mode)||!device.availableModes.includes(mode))throw new SdmError('Unsupported thermostat mode');
 const heat=mode==='HEAT'||mode==='HEATCOOL',cool=mode==='COOL'||mode==='HEATCOOL';
 if((heat&&(!finite(heatF)||heatF<55||heatF>85))||(cool&&(!finite(coolF)||coolF<55||coolF>85))||(heat&&cool&&coolF-heatF<3))throw new SdmError('Temperature outside 55–85°F or heat/cool difference smaller than 3°F');
 const plan=[];
 // Google refuses new temperatures in Eco, so choosing one leaves Eco first.
 if(device.eco)plan.push({command:'sdm.devices.commands.ThermostatEco.SetMode',params:{mode:'OFF'}});
 if(mode!==device.mode)plan.push({command:'sdm.devices.commands.ThermostatMode.SetMode',params:{mode}});
 const name=mode==='HEAT'?'SetHeat':mode==='COOL'?'SetCool':'SetRange';
 plan.push({command:'sdm.devices.commands.ThermostatTemperatureSetpoint.'+name,params:{...(heat?{heatCelsius:c(heatF)}:{}),...(cool?{coolCelsius:c(coolF)}:{})}});
 return plan;
}
export function adapter(cfg,request=fetch){
 const {projectId,clientId,clientSecret,refreshToken}=cfg;
 if(!/^[A-Za-z0-9-]+$/.test(projectId||'')||!clientId||!clientSecret||!refreshToken)throw new Error('Configure SDM PROJECT_ID, CLIENT_ID, CLIENT_SECRET and REFRESH_TOKEN');
 let token='',until=0,pending;
 async function access(){
  if(token&&Date.now()<until)return token;
  if(pending)return pending;
  pending=(async()=>{const r=await request(TOKEN,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({client_id:clientId,client_secret:clientSecret,refresh_token:refreshToken,grant_type:'refresh_token'}),signal:AbortSignal.timeout(12000)});if(!r.ok)throw new SdmError('Google authorization failed. Check or renew the server connection.',502);const v=await r.json();if(!v.access_token)throw new SdmError('Google authorization response incomplete',502);token=v.access_token;until=Date.now()+Math.max(0,Number(v.expires_in||3600)-60)*1000;return token})().finally(()=>{pending=null});
  return pending;
 }
 function path(id){if(typeof id!=='string'||!/^[A-Za-z0-9_-]{1,512}$/.test(id))throw new SdmError('Invalid device ID');return 'enterprises/'+projectId+'/devices/'+id}
 async function call(path,body){let key=await access(),r=await request(API+path,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+key,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(25000)});if(r.status===401){token='';until=0;throw new SdmError('Google connection expired; retry after refreshing',502)}if(!r.ok){if(r.status===403)throw new SdmError('Google denied permission for this device',403);if(r.status===404)throw new SdmError('Device not found',404);if(r.status===429)throw new SdmError('Google device rate limit reached; try later',429);throw new SdmError('Google could not complete the request (HTTP '+r.status+')',502)}return r.json()}
 async function get(id){return normalizeDevice(await call(path(id)))}
 async function list(){let v=await call('enterprises/'+projectId+'/devices');return (v.devices||[]).map(normalizeDevice).filter(d=>d.id&&['THERMOSTAT','CAMERA','DOORBELL','DISPLAY'].includes(d.type))}
 async function execute(id,command,params){return call(path(id)+':executeCommand',{command,params})}
 async function thermostat(input){let d=await get(input.id),plan=thermostatPlan(d,input);for(const p of plan)await execute(input.id,p.command,p.params);return {accepted:true}}
 /** Goes back to the temperature that was set before Eco. */
 async function leaveEco(id){let d=await get(id);if(d.type!=='THERMOSTAT')throw new SdmError('Device is not a thermostat');if(d.online===false)throw new SdmError('Thermostat is offline',409);if(d.eco)await execute(id,'sdm.devices.commands.ThermostatEco.SetMode',{mode:'OFF'});return {accepted:true}}
 async function startCamera(id,offerSdp){if(typeof offerSdp!=='string'||offerSdp.length>65000||!/^v=0\r?\n/.test(offerSdp)||!offerSdp.endsWith('\n')||!offerSdp.includes('m=audio')||!offerSdp.includes('m=video')||!offerSdp.includes('m=application'))throw new SdmError('Invalid WebRTC offer');let d=await get(id);if(!['CAMERA','DOORBELL','DISPLAY'].includes(d.type)||!d.webrtc||d.online===false)throw new SdmError('Camera does not report available WebRTC access',409);let v=(await execute(id,'sdm.devices.commands.CameraLiveStream.GenerateWebRtcStream',{offerSdp})).results||{};if(typeof v.answerSdp!=='string'||typeof v.mediaSessionId!=='string'||!Number.isFinite(Date.parse(v.expiresAt)))throw new SdmError('Google did not return a valid camera stream',502);return v}
 async function stopCamera(id,mediaSessionId){await execute(id,'sdm.devices.commands.CameraLiveStream.StopWebRtcStream',{mediaSessionId})}
 return {list,thermostat,leaveEco,startCamera,stopCamera};
}
