import {inbox,capacity} from './inbox.js'
import {initialize} from './schema.js'
import {quiz} from './quiz.js'

export async function webhookSecret(token) {
  const bytes=new TextEncoder().encode('qiantaixiaomei:webhook:v1:'+token)
  const hash=await crypto.subtle.digest('SHA-256',bytes)
  return Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,'0')).join('')
}

export function classify(message) {
  const body = (message.text || message.caption || '').normalize('NFKC')
    .replace(/[\u200b-\u200f\ufeff]/g,'').toLowerCase()
  const link = /https?:|t\.me\/|@[\w]{4,}|www\./.test(body) ||
    [...message.entities||[],...message.caption_entities||[]].some(e=>['text_link','url','mention'].includes(e.type))
  const promo = /推广|返佣|日赚|兼职|引流|空投|博彩|稳赚|刷单|代投|拉群|接广告|加群|招商|招代理|免费领取|usdt|赚钱/.test(body)
  const template = body.replace(/https?:\/\/\S+|t\.me\/\S+|@\w+|\d+/g,' ').replace(/[\p{P}\p{S}\s]/gu,'')
  return {
    sample: body.slice(0,240) || (message.photo?'[图片]':'[媒体或其他消息]'),
    fingerprint: template.length>=12 ? template.slice(0,180):null,
    risky: /t\.me\/(joinchat\/|\+)|稳赚|刷单|日赚/.test(body) ||
      (promo && (link || !!message.forward_origin || body.length>60))
  }
}

export default {
 async fetch(request,env) {
  const url = new URL(request.url)
  const path = url.pathname
  const reply = (text,status=200)=>new Response(text,{status})
  if(request.method!=='POST') return reply('missing',404)
  const now = Math.floor(Date.now()/1000)
  const group = Number(env.ADMIN_GROUP_ID)
  const admin = Number(env.ADMIN_ID)
  const sql = (query,...args)=>env.DB.prepare(query).bind(...args)
  const get = id=>sql('SELECT * FROM users WHERE id=?',id).first()
  async function api(method,params) {
    const res = await fetch('https://api.telegram.org/bot'+env.BOT_TOKEN+'/'+method,{
      method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(params)
    })
    const data = await res.json()
    if(!data.ok) {
      const error=Error(method+' '+data.error_code)
      error.code=data.error_code
      error.missingTopic=!!params.message_thread_id && data.error_code===400 &&
        /message thread not found|topic_deleted/i.test(data.description||'')
      throw error
    }
    return data.result
  }
  const send = (chat_id,text,rows=[])=>api('sendMessage',{chat_id,text,
    ...(rows.length?{reply_markup:{inline_keyboard:rows}}:{}),link_preview_options:{is_disabled:true}})
  const button = (text,callback_data)=>({text,callback_data})
  const {store,review,deliver,queue,moderate}=inbox({db:env.DB,sql,get,api,send,button,now,group,admin})
  const {start,answer}=quiz({sql,api,send,deliver,now})

  async function callback(q) {
    const id=q.from.id
    const chat=q.message?.chat.id
    if(typeof q.data!=='string') return
    try {
      await api('answerCallbackQuery',{callback_query_id:q.id})
    } catch {
      // Telegram may retry after the callback acknowledgement has expired.
    }
    if(chat===id && q.data.startsWith('quiz:')) return answer(q)
    if(chat===id && q.data==='help') {
      const u=await get(id)
      if(u && !u.blocked && !u.review && !u.verified) await review(id)
      return
    }
    if(id!==admin || ![admin,group].includes(chat)) return
    const [action,value,revision]=q.data.split(':')
    const uid=Number(value)
    if(!Number.isSafeInteger(uid) || uid<1) return
    if(chat===admin && action==='page') return queue(uid)
    if(chat===group && !['block','unblock'].includes(action)) return
    if(chat===admin && !revision && action!=='unblock') return send(admin,'请发送 /review 获取新版审核卡片。')
    return moderate(action,uid,revision)
  }
  async function handle(update) {
    if(update.callback_query) return callback(update.callback_query)
    const m=update.message || update.edited_message
    if(!m || !m.from || m.from.is_bot) return
    const id=m.from.id
    const mid=m.message_id
    if(m.chat.id===group && id===admin && m.is_topic_message && !update.edited_message && !m.forum_topic_created) {
      const u=await sql('SELECT * FROM users WHERE topic=? AND blocked=0',m.message_thread_id).first()
      if(!u) return
      try {
        await api('copyMessage',{chat_id:u.id,from_chat_id:group,message_id:mid})
      } catch {
        return api('sendMessage',{chat_id:group,message_thread_id:m.message_thread_id,text:'回复失败，请检查用户状态或消息类型。'})
      }
      await sql('UPDATE users SET trusted=1 WHERE id=?',u.id).run()
      return
    }
    if(m.chat.type!=='private'||m.chat.id!==id) return
    if(id===admin && ['/review','/start'].includes(m.text)) return queue()
    const u=await sql(`INSERT INTO users(id,window,hits) VALUES(?,?,1)
      ON CONFLICT(id) DO UPDATE SET hits=CASE WHEN window<=? THEN 1 ELSE hits+1 END,
      window=CASE WHEN window<=? THEN ? ELSE window END RETURNING *`,id,now,now-15,now-15,now).first()
    if(u.blocked) return
    const info=classify(m)
    if(update.edited_message) {
      const edited=await store(m,info,true)
      if(edited) {
        if(edited.review) return review(id,'已更新暂存内容，等待人工审核。')
        if(edited.verified) return deliver(id)
        return send(id,'已更新暂存内容，请继续验证。')
      }
      if(!u.verified || u.review || !u.topic || info.risky ||
        !await sql('SELECT uid FROM delivered WHERE uid=? AND mid=?',id,mid).first()) return
      const content=m.text||m.caption||info.sample
      try {
        return await api('sendMessage',{chat_id:group,message_thread_id:u.topic,
          text:('用户修改了消息 #'+mid+'\n'+content).slice(0,4096),link_preview_options:{is_disabled:true}})
      } catch(error) {
        if(!error.missingTopic) throw error
        await sql('UPDATE users SET topic=NULL WHERE id=? AND topic=?',id,u.topic).run()
        return send(id,'原客服话题已删除，修改内容未转交，请重新发送。')
      }
    }
    if(u.hits>12) return
    if(u.hits===12) return send(id,'发送过快，本条未保存。接下来 15 秒内的消息也不会保存，请稍后重发。')
    if(m.text==='/start') {
      if(u.review) return send(id,'已在人工审核中，补充内容可直接发送。')
      if(u.verified) return u.pending?deliver(id):send(id,'请直接发送咨询内容。')
    } else {
      const fresh=await store(m,info,false)
      if(!fresh) {
        const duplicate=await sql('SELECT mid FROM inbox WHERE uid=? AND mid=? UNION ALL SELECT mid FROM delivered WHERE uid=? AND mid=?',id,mid,id,mid).first()
        if(duplicate) return
        return send(id,'暂存已满（最多 '+capacity+' 条），本条未保存，请稍后重发。')
      }
      if(fresh.review) {
        const count=await sql('SELECT count(*) n FROM inbox WHERE uid=?',id).first()
        return review(id,'已暂存 '+count.n+' 条，等待人工审核。通过后按顺序转交。')
      }
      if(fresh.verified) return deliver(id)
      if(u.pending && fresh.nonce && fresh.expires>now) return send(id,'已追加暂存，请继续完成上方验证。')
    }
    if(u.cooldown>now) return send(id,'验证暂时冷却中，请稍后重试。',[[button('申请人工接入','help')]])
    await start(await get(id))
  }
  try {
    if(path!=='/telegram' || !env.BOT_TOKEN) return reply('denied',403)
    const header=request.headers.get('X-Telegram-Bot-Api-Secret-Token')
    if(!header || header!==await webhookSecret(env.BOT_TOKEN)) return reply('denied',403)
    const update=await request.json()
    if(!Number.isSafeInteger(update.update_id)) return reply('invalid',400)
    await initialize(env.DB)
    if((await sql('INSERT OR IGNORE INTO updates VALUES(?,?)',update.update_id,now).run()).meta.changes) {
      try { await handle(update) }
      catch(error) {
        // Retrying notifications to a user who blocked the bot stalls the webhook.
        if(error.code===403) return reply('ok')
        await sql('DELETE FROM updates WHERE id=?',update.update_id).run()
        throw error
      }
    }
    return reply('ok')
  } catch(error) {
    console.error(error.code||error.name)
    return reply('服务暂时不可用，请稍后重试',503)
  }
 },
 async scheduled(event,env) {
   const now=Math.floor(event.scheduledTime/1000)
   await initialize(env.DB)
   await env.DB.batch([
    env.DB.prepare('DELETE FROM updates WHERE ts<?').bind(now-172800),
    env.DB.prepare('DELETE FROM delivered WHERE ts<?').bind(now-2592000),
    env.DB.prepare('DELETE FROM inbox WHERE uid IN (SELECT id FROM users WHERE seen<? AND lease<?)').bind(now-604800,now),
    env.DB.prepare('UPDATE users SET pending=NULL,original=NULL,caption=NULL,sample=NULL,review=0,fingerprint=NULL WHERE seen<? AND lease<? AND (review=1 OR pending IS NOT NULL OR fingerprint IS NOT NULL)').bind(now-604800,now)
   ])
 }
}
