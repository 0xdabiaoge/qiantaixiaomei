import {challenge,render} from './challenge.js'

export function quiz({sql,api,send,deliver,now}) {
  async function show(user,messageId,notice='') {
    const task=JSON.parse(user.nonce)
    const view=render(task,user.pending)
    if(notice) view.text=notice+'\n'+view.text
    if(messageId) {
      try {
        return await api('editMessageText',{chat_id:user.id,message_id:messageId,...view})
      } catch {
        // Deleted messages cannot be edited. Send the current question separately.
      }
    }
    await api('sendMessage',{chat_id:user.id,...view})
  }

  async function start(user) {
    const fresh=await sql(`UPDATE users SET nonce=?,expires=? WHERE id=? AND verified=0
      AND blocked=0 AND review=0 AND cooldown<=? AND nonce IS ? RETURNING *`,
      JSON.stringify(challenge()),now+120,user.id,now,user.nonce).first()
    if(fresh) await show(fresh,null,'欢迎联系前台。')
  }

  async function answer(q) {
    const id=q.from.id
    const [,key,step,choice]=q.data.split(':')
    const user=await sql('SELECT * FROM users WHERE id=? AND blocked=0 AND review=0 AND verified=0 AND cooldown<=?',id,now).first()
    if(!user?.nonce || !user.nonce.startsWith('{')) return
    const task=JSON.parse(user.nonce)
    if(task.key!==key || String(task.step)!==step) return

    const messageId=q.message.message_id
    const expired=user.expires<=now
    const swap=choice==='new'
    const correct=String(task.answers[task.step])===choice
    const save=(changes,...args)=>sql('UPDATE users SET '+changes+
      ' WHERE id=? AND nonce=? AND blocked=0 AND review=0 AND verified=0 AND cooldown<=? RETURNING *',
      ...args,id,user.nonce,now).first()

    if(expired || swap || !correct) {
      const wrong=!expired && !swap
      const fails=user.fails+Number(wrong)
      if(fails>=3) {
        const locked=await save('nonce=NULL,expires=0,fails=0,cooldown=?',now+900)
        if(locked) await send(id,'连续答错 3 次，请在 15 分钟后发送 /start，或申请人工接入。',
          [[{text:'申请人工接入',callback_data:'help'}]])
        return
      }
      const fresh=await save('nonce=?,expires=?,fails=?',JSON.stringify(challenge()),now+120,fails)
      const notice=expired?'上一题已过期。':swap?'已换题。':'顺序有误，还可尝试 '+(3-fails)+' 次。'
      if(fresh) await show(fresh,messageId,notice)
      return
    }
    if(task.step===0) {
      task.step=1
      const next=await save('nonce=?',JSON.stringify(task))
      if(next) await show(next,messageId)
      return
    }
    const done=await save('verified=1,nonce=NULL,expires=0,fails=0,cooldown=0')
    if(!done) return
    try {
      await api('editMessageText',{chat_id:id,message_id:messageId,
        text:done.pending?'验证通过，正在依次转交暂存内容。':'验证通过，请发送咨询内容。',
        reply_markup:{inline_keyboard:[]}})
    } catch {
      await send(id,'验证通过。').catch(()=>{})
    }
    if(done.pending) await deliver(id)
  }
  return {start,answer}
}
