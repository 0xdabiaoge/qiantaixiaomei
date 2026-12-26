import {identity,page} from './verify.js'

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
  if(request.method==='GET' && /^\/check\/[a-f0-9-]{36}$/.test(path)) return page(env.SITE_KEY)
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
    if(!data.ok) throw Error(method+' '+data.error_code)
    return data.result
  }
  const send = (chat_id,text,rows=[])=>api('sendMessage',{chat_id,text,
    ...(rows.length?{reply_markup:{inline_keyboard:rows}}:{}),link_preview_options:{is_disabled:true}})
  const button = (text,callback_data)=>({text,callback_data})
  async function review(id) {
    await sql('UPDATE users SET review=1 WHERE id=? AND blocked=0',id).run()
    await send(id,'已加入人工审核，请等待处理。')
  }
  async function deliver(id) {
    const u = await sql(`UPDATE users SET lease=? WHERE id=? AND pending IS NOT NULL
      AND blocked=0 AND verified=1 AND review=0 AND lease<? RETURNING *`,now+60,id,now).first()
    if(!u) return
    let topic=u.topic
    try {
      if(!topic) {
        const created=await api('createForumTopic',{chat_id:group,name:'访客 · '+id})
        topic=created.message_thread_id
        await sql('UPDATE users SET topic=? WHERE id=?',topic,id).run()
        await api('sendMessage',{chat_id:group,message_thread_id:topic,text:'用户 '+id,
          reply_markup:{inline_keyboard:[[button('封禁','block:'+id),button('解封','unblock:'+id)]]}})
      }
      const latest=await get(id)
      if(latest.blocked || latest.review || latest.pending!==u.pending) return
      if(u.original) {
        await api('sendMessage',{chat_id:group,message_thread_id:topic,text:u.original,link_preview_options:{is_disabled:true}})
      } else {
        await api('copyMessage',{chat_id:group,message_thread_id:topic,from_chat_id:id,message_id:u.pending,caption:u.caption||''})
      }
      await env.DB.batch([
        sql('INSERT OR IGNORE INTO delivered VALUES(?,?,?)',id,u.pending,now),
        sql('UPDATE users SET pending=NULL,original=NULL,caption=NULL,sample=NULL WHERE id=? AND pending=?',id,u.pending)
      ])
    } catch(error) {
      await sql('UPDATE users SET review=1 WHERE id=? AND pending IS NOT NULL',id).run()
      await send(id,'转交失败，已转人工处理。')
      console.error(error.message)
    } finally {
      await sql('UPDATE users SET lease=0 WHERE id=?',id).run()
    }
  }

  async function verify(data) {
    const id=await identity(data.raw,env.BOT_TOKEN,now)
    if(!id) return reply('请从机器人重新打开',403)
    const u=await get(id)
    if(!u || u.blocked || !u.nonce || u.nonce!==data.nonce || u.expires<now || u.cooldown>now)
      return reply('申请已失效，请返回聊天重新申请',403)
    const result=await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify',{
      method:'POST',body:new URLSearchParams({secret:env.TURNSTILE_SECRET,response:data.token})
    }).then(r=>r.json())
    if(!result.success || result.hostname!==url.hostname || result.action!=='contact' || result.cdata!==u.nonce) {
      if(result['error-codes']?.includes('invalid-input-response'))
        await sql(`UPDATE users SET fails=(fails+1)%3,cooldown=CASE WHEN fails>=2 THEN ? ELSE 0 END
          WHERE id=? AND nonce=? AND cooldown<=?`,now+900,id,u.nonce,now).run()
      return reply('验证未完成，请返回聊天重试或申请人工接入',400)
    }
    const done=await sql(`UPDATE users SET verified=1,nonce=NULL,fails=0 WHERE id=? AND nonce=?
      AND blocked=0 AND cooldown<=? AND expires>=? RETURNING *`,id,u.nonce,now,now).first()
    if(!done) return reply('申请已失效',409)
    if(!done.review) await deliver(id)
    const status=done.review?'已进入人工审核':!done.pending?'验证通过，请发送咨询内容':'验证通过，请返回聊天查看接待状态'
    await send(id,status)
    return reply(status)
  }

  async function queue() {
    const {results}=await sql(`SELECT min(id) id,count(*) n FROM users WHERE review=1
      GROUP BY coalesce(fingerprint,id) ORDER BY min(seen) LIMIT 6`).all()
    if(!results.length) return send(admin,'暂无待审申请')
    for(const row of results) {
      const u=await get(row.id)
      await send(admin,'申请 '+u.id+' · 同类 '+row.n+' 人\n'+(u.sample||'申请人工验证'),[
        [button('放行','allow:'+u.id),button('封禁','block:'+u.id),button('忽略','skip:'+u.id)],
        ...(row.n>1?[[button('下一位','next:'+u.id)]]:[])
      ])
    }
  }
  async function callback(q) {
    const id=q.from.id
    const chat=q.message?.chat.id
    await api('answerCallbackQuery',{callback_query_id:q.id})
    if(chat===id && q.data==='help') {
      const u=await get(id)
      if(u && !u.blocked && !u.review && !u.verified) await review(id)
      return
    }
    if(id!==admin || ![admin,group].includes(chat)) return
    const [action,value]=q.data.split(':')
    const uid=Number(value)
    const u=await get(uid)
    if(!u) return
    if(action==='block') {
      await sql('UPDATE users SET blocked=1,verified=0,trusted=0,nonce=NULL,pending=NULL,original=NULL,caption=NULL,sample=NULL,review=0 WHERE id=?',uid).run()
    } else if(action==='unblock') {
      await sql('UPDATE users SET blocked=0 WHERE id=?',uid).run()
    } else if(chat===admin && u.review) {
      if(action==='next') {
        await sql('UPDATE users SET seen=? WHERE id=?',now,uid).run()
        const other=await sql('SELECT id FROM users WHERE fingerprint=? AND review=1 AND id<>? ORDER BY seen LIMIT 1',u.fingerprint,uid).first()
        if(other) {
          const item=await get(other.id)
          return send(admin,other.id+'\n'+item.sample,[[button('放行','allow:'+item.id),button('封禁','block:'+item.id)]])
        }
      } else if(action==='allow') {
        await sql('UPDATE users SET verified=1,review=0,nonce=NULL,cooldown=0 WHERE id=? AND blocked=0',uid).run()
        if(u.pending) await deliver(uid)
        else await send(uid,'已放行，请发送咨询。')
      } else if(action==='skip') {
        await sql('UPDATE users SET review=0,pending=NULL,original=NULL,caption=NULL,sample=NULL WHERE id=?',uid).run()
      }
    } else return
    await send(admin,'已处理 '+uid+' · '+action)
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
        await sql('UPDATE users SET trusted=1 WHERE id=?',u.id).run()
      } catch {
        await api('sendMessage',{chat_id:group,message_thread_id:m.message_thread_id,text:'回复失败，请检查用户状态或消息类型。'})
      }
      return
    }
    if(m.chat.type!=='private'||m.chat.id!==id) return
    if(id===admin && ['/review','/start'].includes(m.text)) return queue()
    const u=await sql(`INSERT INTO users(id,window,hits) VALUES(?,?,1)
      ON CONFLICT(id) DO UPDATE SET hits=CASE WHEN window<=? THEN 1 ELSE hits+1 END,
      window=CASE WHEN window<=? THEN ? ELSE window END RETURNING *`,id,now,now-15,now-15,now).first()
    if(u.blocked || u.hits>12) return
    if(u.hits===12) return send(id,'发送过快，请稍后重试。')
    const info=classify(m)
    if(update.edited_message) {
      if(u.pending===mid) {
        await sql('UPDATE users SET pending=NULL,original=NULL,caption=NULL,sample=NULL WHERE id=? AND pending=?',id,mid).run()
        return send(id,'待转交内容已修改，请重新发送。')
      }
      if(!u.verified || !u.topic || info.risky || !await sql('SELECT uid FROM delivered WHERE uid=? AND mid=?',id,mid).first()) return
      return api('sendMessage',{chat_id:group,message_thread_id:u.topic,text:'用户修改了消息 #'+mid+'\n'+info.sample,link_preview_options:{is_disabled:true}})
    }
    if(u.review) return u.hits===1 ? send(id,'已在人工审核中。') : undefined
    if(u.lease>=now) return send(id,'上一条正在转交，请稍后重发。')
    if(m.text!=='/start' && !u.pending) {
      await sql('UPDATE users SET pending=?,original=?,caption=?,sample=?,fingerprint=?,seen=?,review=? WHERE id=? AND pending IS NULL',
        mid,m.text||null,m.caption||null,info.sample,info.fingerprint,now,Number(info.risky),id).run()
      if(info.fingerprint && !u.trusted && await sql('SELECT id FROM users WHERE fingerprint=? AND seen>? AND id<>? AND trusted=0',info.fingerprint,now-600,id).first())
        await sql('UPDATE users SET review=1 WHERE id=?',id).run()
    }
    if(u.verified) {
      if(m.text==='/start') return send(id,'请直接发送咨询内容。')
      if((await get(id)).review) return review(id)
      return deliver(id)
    }
    if((await get(id)).review) return review(id)
    if(u.cooldown>now) return send(id,'验证暂时冷却中，请稍后重试。',[[button('申请人工接入','help')]])
    const session=await sql(`UPDATE users SET nonce=?,expires=? WHERE id=? AND expires<? AND verified=0 RETURNING nonce`,
      crypto.randomUUID(),now+300,id,now).first()
    await send(id,'欢迎联系前台。请先验证，首条咨询会在通过后自动检查。',[
      [{text:'开始验证',web_app:{url:url.origin+'/check/'+(session?.nonce||u.nonce)}}],
      [button('申请人工接入','help')]
    ])
  }
  try {
    if(path==='/verify') return await verify(await request.json())
    if(path!=='/telegram' || !env.WEBHOOK_SECRET || request.headers.get('X-Telegram-Bot-Api-Secret-Token')!==env.WEBHOOK_SECRET) return reply('denied',403)
    const update=await request.json()
    if(!Number.isSafeInteger(update.update_id)) return reply('invalid',400)
    if((await sql('INSERT OR IGNORE INTO updates VALUES(?,?)',update.update_id,now).run()).meta.changes) {
      try { await handle(update) }
      catch(error) {
        await sql('DELETE FROM updates WHERE id=?',update.update_id).run()
        throw error
      }
    }
    return reply('ok')
  } catch(error) {
    console.error(error.name)
    return reply('服务暂时不可用，请稍后重试',503)
  }
 },
 async scheduled(event,env) {
   const now=Math.floor(event.scheduledTime/1000)
   await env.DB.batch([
    env.DB.prepare('DELETE FROM updates WHERE ts<?').bind(now-172800),
    env.DB.prepare('DELETE FROM delivered WHERE ts<?').bind(now-2592000),
    env.DB.prepare('UPDATE users SET pending=NULL,original=NULL,caption=NULL,sample=NULL,review=0,fingerprint=NULL WHERE seen<? AND (pending IS NOT NULL OR fingerprint IS NOT NULL)').bind(now-604800)
   ])
 }
}


