const ACTIONS = new Set([
  'analyze','characters','locations','storyboard','scene','animation','voice','lipsync',
  'dubbing','subtitles','music','effects','assemble','render','quality','jobs'
]);
const JSON_LIMIT = 20 * 1024 * 1024;
export async function onRequest({ request, env, params }) {
  const action=String(params.action||'').toLowerCase();
  if(!ACTIONS.has(action)) return Response.json({ok:false,code:'REA_ACTION_NOT_FOUND',error:'Action REA inconnue.',allowed:[...ACTIONS]},{status:404});
  if(!['GET','POST'].includes(request.method)) return Response.json({ok:false,error:'Méthode non autorisée.'},{status:405,headers:{Allow:'GET, POST'}});
  if(!env.REA_PROVIDER_URL||!env.REA_PROVIDER_API_KEY) return Response.json({ok:false,code:'REA_PROVIDER_NOT_CONFIGURED',error:'Fournisseur IA absent. Configurer REA_PROVIDER_URL et REA_PROVIDER_API_KEY dans les secrets Cloudflare Pages.'},{status:503});
  if(request.method==='POST') { const len=Number(request.headers.get('content-length')||0); if(len>JSON_LIMIT)return Response.json({ok:false,error:'Requête supérieure à 20 Mo. Héberger les médias puis transmettre leurs URLs.'},{status:413}); }
  const base=String(env.REA_PROVIDER_URL).replace(/\/+$/,'');
  const headers=new Headers({Authorization:`Bearer ${env.REA_PROVIDER_API_KEY}`,Accept:'application/json'});
  const ct=request.headers.get('content-type'); if(ct)headers.set('Content-Type',ct);
  let body; if(request.method==='POST')body=await request.arrayBuffer();
  const url=`${base}/api/rea/${action}${new URL(request.url).search}`;
  try { const upstream=await fetch(url,{method:request.method,headers,body,redirect:'manual'}); const out=new Headers(upstream.headers);out.delete('set-cookie');out.delete('content-length');out.set('Cache-Control','no-store');out.set('X-Content-Type-Options','nosniff');return new Response(upstream.body,{status:upstream.status,headers:out}); }
  catch { return Response.json({ok:false,code:'REA_PROVIDER_UNREACHABLE',error:'Fournisseur REA injoignable. Vérifier REA_PROVIDER_URL et son serveur.'},{status:502}); }
}
