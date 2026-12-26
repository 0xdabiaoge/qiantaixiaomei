import {parseEnv} from 'node:util'
import {readFileSync} from 'node:fs'
const config=parseEnv(readFileSync('.dev.vars','utf8'))
const {BOT_TOKEN,ADMIN_ID,ADMIN_GROUP_ID,WEBHOOK_SECRET}=config
async function telegram(method,body={}) {
  const response=await fetch('https://api.telegram.org/bot'+BOT_TOKEN+'/'+method,{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)
  })
  const data=await response.json()
  if(!data.ok) throw Error(method+' failed '+data.error_code)
  return data.result
}
async function main(){
  if(!BOT_TOKEN || !/^[1-9]\d+$/.test(ADMIN_ID) || !/^-100\d+$/.test(ADMIN_GROUP_ID)) throw Error('请核对机器人和管理员配置')
  const bot=await telegram('getMe')
  const group=await telegram('getChat',{chat_id:ADMIN_GROUP_ID})
  const member=async user_id=>telegram('getChatMember',{chat_id:ADMIN_GROUP_ID,user_id})
  const self=await member(bot.id)
  const owner=await member(Number(ADMIN_ID))
  if(!group.is_forum || !self.can_manage_topics || !['creator','administrator'].includes(owner.status)) throw Error('请检查话题和管理员权限')
  const current=await telegram('getWebhookInfo')
  console.log('@'+bot.username,group.title,'积压更新',current.pending_update_count,'已绑定地址',!!current.url)
  if(!process.argv[2]) return
  const url=new URL(process.argv[2])
  if(url.protocol!=='https:' || !url.hostname.endsWith('.workers.dev') || !/^[\w-]{32,256}$/.test(WEBHOOK_SECRET||'')) throw Error('请检查域名和 Webhook 密钥')
  const target=url.origin+'/telegram'
  if(current.url && current.url!==target) throw Error('已有其他 Webhook，请先核对')
  const check=await fetch(url.origin+'/check/'+crypto.randomUUID())
  if(!check.ok || !config.SITE_KEY || !(await check.text()).includes(config.SITE_KEY)) throw Error('验证页面未就绪')
  await telegram('setWebhook',{url:target,secret_token:WEBHOOK_SECRET,max_connections:1,
    allowed_updates:['message','edited_message','callback_query'],drop_pending_updates:false})
  if((await telegram('getWebhookInfo')).url!==target) throw Error('Webhook 核对失败')
  console.log('Webhook 已绑定')
}
main().catch(error=>{console.error(error.message);process.exitCode=1})
