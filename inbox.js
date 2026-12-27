// users.pending points at the first queued message. Each edit gets a new
// sequence number, so an old moderation card cannot approve unseen changes.
export const capacity=20

export function inbox({db,sql,get,api,send,button,now,group,admin}) {
  const rows=async id=>(await sql('SELECT * FROM inbox WHERE uid=? ORDER BY mid',id).all()).results
  const revision=items=>Math.max(0,...items.map(item=>item.seq))
  const version='(SELECT coalesce(max(seq),0) FROM inbox WHERE uid=users.id)'
  const head='(SELECT min(mid) FROM inbox WHERE uid=users.id)'

  async function store(message,info,edited) {
    const {message_id:mid,from:{id}}=message
    const condition=edited
      ? 'EXISTS(SELECT 1 FROM inbox WHERE uid=? AND mid=?)'
      : '(SELECT count(*) FROM inbox WHERE uid=?)<? AND NOT EXISTS(SELECT 1 FROM delivered WHERE uid=? AND mid=?)'
    const args=edited?[id,mid]:[id,capacity,id,mid]
    const duplicate=info.fingerprint && await sql(
      'SELECT id FROM users WHERE fingerprint=? AND seen>? AND id<>? AND trusted=0 LIMIT 1',
      info.fingerprint,now-600,id).first()
    const sample=message.text?info.sample:(message.photo?'[图片] ':'[媒体] ')+(message.caption?info.sample:'')
    const [insert,updated]=await db.batch([
      sql(`INSERT OR ${edited?'REPLACE':'IGNORE'} INTO inbox(uid,mid,original,caption,sample,ts)
        SELECT ?,?,?,?,?,? WHERE ${condition} AND EXISTS(SELECT 1 FROM users WHERE id=? AND blocked=0)`,
        id,mid,message.text||null,message.caption||null,sample,now,...args,id),
      sql(`UPDATE users SET pending=${head},seen=?,sample=?,fingerprint=?,
        review=CASE WHEN ? OR (trusted=0 AND ?) THEN 1 ELSE review END
        WHERE id=? AND EXISTS(SELECT 1 FROM inbox WHERE uid=? AND mid=?)`,
        now,sample,info.fingerprint,Number(info.risky),Number(!!duplicate),id,id,mid)
    ])
    if(!insert.meta.changes) return null
    if(!updated.meta.changes) throw Error('inbox metadata update failed')
    return get(id)
  }

  async function review(id,notice='已加入人工审核，请等待处理。') {
    await sql('UPDATE users SET review=1,nonce=NULL,expires=0,seen=? WHERE id=? AND blocked=0',now,id).run()
    await send(id,notice)
  }

  async function openTopic(id) {
    const created=await api('createForumTopic',{chat_id:group,name:'访客 · '+id})
    const topic=created.message_thread_id
    await sql('UPDATE users SET topic=? WHERE id=?',topic,id).run()
    await api('sendMessage',{chat_id:group,message_thread_id:topic,text:'用户 '+id,
      reply_markup:{inline_keyboard:[[button('封禁','block:'+id),button('解封','unblock:'+id)]]}})
    return topic
  }

  async function transfer(id,topic,item) {
    const target={chat_id:group,message_thread_id:topic}
    if(item.original) {
      return api('sendMessage',{...target,text:item.original,link_preview_options:{is_disabled:true}})
    }
    return api('copyMessage',{...target,from_chat_id:id,message_id:item.mid,caption:item.caption||''})
  }

  async function deliver(id) {
    const lease=now+90
    const user=await sql(`UPDATE users SET lease=? WHERE id=? AND pending IS NOT NULL
      AND blocked=0 AND verified=1 AND review=0 AND lease<? RETURNING *`,lease,id,now).first()
    if(!user) return
    let topic=user.topic
    try {
      // Check the lease and moderation status before every Telegram request.
      for(let i=0;i<capacity;i++) {
        const item=await sql(`SELECT i.* FROM inbox i JOIN users u ON i.uid=u.id
          WHERE u.id=? AND u.lease=? AND u.review=0 AND u.blocked=0 AND u.verified=1
          ORDER BY i.mid LIMIT 1`,id,lease).first()
        if(!item) break
        if(!topic) topic=await openTopic(id)
        try {
          await transfer(id,topic,item)
        } catch(error) {
          // Re-create only a definitively missing thread, never a closed or rate-limited one.
          if(!error.missingTopic) throw error
          topic=await openTopic(id)
          await transfer(id,topic,item)
        }
        await db.batch([
          sql('INSERT OR IGNORE INTO delivered VALUES(?,?,?)',id,item.mid,now),
          sql('DELETE FROM inbox WHERE uid=? AND seq=?',id,item.seq),
          sql(`UPDATE users SET pending=${head},original=NULL,caption=NULL,sample=NULL WHERE id=?`,id)
        ])
      }
    } catch(error) {
      const held=await sql('UPDATE users SET review=1 WHERE id=? AND blocked=0 AND pending IS NOT NULL',id).run()
      if(held.meta.changes) await send(id,'部分消息未能转交，已保留待处理内容并转人工，请勿重复发送。')
      console.error('delivery',error.code||error.name)
    } finally {
      await sql('UPDATE users SET lease=0 WHERE id=? AND lease=?',id,lease).run()
    }
  }

  async function card(id,notice='') {
    const items=await rows(id)
    const token=id+':'+revision(items)
    const preview=items.map((item,i)=>(i+1)+'. '+Array.from(item.sample).slice(0,85).join('')+(item.sample.length>85?'…':'')).join('\n')
    await send(admin,notice+'申请 '+id+' · 共 '+items.length+' 条\n'+(preview||'请求人工接入'),[
      [button('放行','allow:'+token),button('封禁','block:'+token),button('忽略','skip:'+token)]
    ])
  }

  async function queue(after=0) {
    // A terminated invocation can leave the post-verification queue without a sender.
    await sql(`UPDATE users SET review=1,lease=0 WHERE review=0 AND verified=1 AND
      blocked=0 AND pending IS NOT NULL AND lease<? AND seen<?`,now,now-90).run()
    const {results}=await sql('SELECT id FROM users WHERE review=1 AND id>? ORDER BY id LIMIT 7',after).all()
    if(!results.length) return send(admin,'暂无待审申请')
    for(const u of results.slice(0,6)) await card(u.id)
    if(results.length>6) await send(admin,'还有其他申请',[[button('下一页','page:'+results[5].id)]])
  }

  async function moderate(action,id,rev) {
    const user=await get(id)
    if(!user) return
    if(action==='unblock') {
      await sql('UPDATE users SET blocked=0 WHERE id=?',id).run()
      return send(admin,'已解封 '+id)
    }
    const liveBlock=action==='block' && rev===undefined
    if(!liveBlock && !user.review) return send(admin,'该申请已处理，请刷新 /review。')
    const guard=liveBlock?'id=?':'id=? AND review=1 AND '+version+'=?'
    const args=liveBlock?[id]:[id,Number(rev)]
    let changed
    if(action==='allow') {
      changed=await sql(`UPDATE users SET verified=1,review=0,nonce=NULL,cooldown=0,fails=0
        WHERE blocked=0 AND ${guard} RETURNING *`,...args).first()
    } else if(['block','skip'].includes(action)) {
      const reset=action==='block'?'blocked=1,verified=0,trusted=0,':''
      const [result]=await db.batch([
        sql(`UPDATE users SET ${reset}nonce=NULL,pending=NULL,original=NULL,caption=NULL,
          sample=NULL,fingerprint=NULL,review=0 WHERE ${guard}`,...args),
        sql('DELETE FROM inbox WHERE uid=? AND EXISTS(SELECT 1 FROM users WHERE id=? AND pending IS NULL AND review=0)',id,id)
      ])
      changed=result.meta.changes
    } else return
    if(!changed && !(await get(id)).review) return send(admin,'申请已处理，请刷新 /review。')
    if(!changed) return card(id,'内容已变化，请重新核对。\n')
    if(action==='allow') {
      if(changed.pending!==null) await deliver(id)
      else await send(id,'已放行，请发送咨询。')
      if((await get(id)).review) return card(id,'仍有未转交的内容，请检查群权限或消息是否可复制。\n')
    }
    if(action==='skip') await send(id,'本次申请未通过，暂存内容已清除。如需咨询请重新发送。').catch(()=>{})
    await send(admin,'已处理 '+id+' · '+action)
  }
  return {store,review,deliver,queue,moderate}
}
