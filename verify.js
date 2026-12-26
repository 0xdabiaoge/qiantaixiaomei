const encoder = new TextEncoder()
async function mac(key, value) {
  const k = await crypto.subtle.importKey('raw',key,{name:'HMAC',hash:'SHA-256'},false,['sign'])
  return new Uint8Array(await crypto.subtle.sign('HMAC',k,encoder.encode(value)))
}

export async function identity(raw,token,now) {
  const params = new URLSearchParams(raw)
  const hash = params.get('hash')
  params.delete('hash')
  params.sort()
  const data = Array.from(params, ([k,v])=>k+'='+v).join('\n')
  const key = await mac(encoder.encode('WebAppData'),token)
  const bytes = await mac(key,data)
  const age = now - Number(params.get('auth_date'))
  if (hash !== Array.from(bytes,x=>x.toString(16).padStart(2,'0')).join('') ||
      !(age>=-30 && age<=300)) return null
  return JSON.parse(params.get('user'))?.id
}

export function page(site) {
  return new Response(`<!doctype html><html lang="zh"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>联系前台</title>
<style>body{background:var(--tg-theme-bg-color,#fafafa);color:var(--tg-theme-text-color,#222);text-align:center;font:16px system-ui;margin:15vh auto}button{background:#1769bb;color:white;border:none;border-radius:12px;padding:12px 28px}</style>
<h2>联系前台</h2><p id="statusText">正在加载验证，请稍候…</p><div id="box"></div>
<button onclick="Telegram.WebApp.close()">返回聊天</button>
<script src="https://telegram.org/js/telegram-web-app.js"></script>
<script>
const app=Telegram.WebApp
app.ready()
const label=document.getElementById('statusText')
const nonce=location.pathname.split('/').pop()
setTimeout(()=>{if(label.textContent.includes('加载'))label.textContent='加载超时，请返回聊天申请人工接入'},15000)
function ready(){
 label.textContent='请完成验证，通过后将自动返回聊天'
 turnstile.render('#box',{sitekey:'${site}',action:'contact',cData:nonce,
 'error-callback':()=>{label.textContent='加载失败，请返回聊天申请人工接入'},
 callback:async token=>{
 try{
 const res=await fetch('/verify',{method:'POST',body:JSON.stringify({token,nonce,raw:app.initData})})
 label.textContent=await res.text()
 if(res.ok)setTimeout(()=>app.close(),900)
 }catch{label.textContent='连接失败，请返回聊天重试'}
 }})
}
</script><script src="https://challenges.cloudflare.com/turnstile/v0/api.js?onload=ready&render=explicit" async defer></script></html>`,{headers:{'content-type':'text/html;charset=utf-8','cache-control':'no-store'}})
}
