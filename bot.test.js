import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import worker,{classify,webhookSecret} from './worker.js'

test('广告及正常咨询',()=>{
 assert.equal(classify({caption:'招代理 @sales123'}).risky,true)
 assert.equal(classify({text:'example.com 无法访问'}).risky,false)
 assert.equal(classify({text:'日赚100 联系 @aaaaaa'}).risky,true)
})
async function setup(t){
 const db=new DatabaseSync(':memory:')
 t.after(()=>db.close())
 const failures=[]
 const DB={prepare:q=>({run:()=>db.prepare(q).run(),bind:(...args)=>{
   const s=db.prepare(q)
   return {first:()=>s.get(...args),run:()=>({meta:s.run(...args)}),all:()=>({results:s.all(...args)})}
 }}),batch:async list=>Promise.all(list.map(s=>s.run()))}
 const env={DB,BOT_TOKEN:'mock',ADMIN_ID:'1',ADMIN_GROUP_ID:'-10'}
 const calls=[]
 const user=id=>db.prepare('select * from users where id=?').get(id)
 t.mock.method(globalThis,'fetch',async (url,o)=>{
   calls.push([url.split('/').pop(),JSON.parse(o.body)])
   if(failures[0]?.(calls.at(-1))) {
     failures.shift()
     return Response.json({ok:false,error_code:400,description:calls.at(-1)[1].text==='话题恢复测试'?'Bad Request: message thread not found':'Bad Request: permission denied'})
   }
   return Response.json({ok:true,result:{message_thread_id:9}})
 })
 const auth=await webhookSecret(env.BOT_TOKEN)
 const post=(body,path='/telegram',secret=auth)=>worker.fetch(new Request('https://test.local'+path,{
   method:'POST',headers:{'X-Telegram-Bot-Api-Secret-Token':secret},body:JSON.stringify(body)
 }),env)
 let seq=0
 const msg=(id,text)=>({from:{id},chat:{type:'private',id},text,message_id:++seq})
 const update=async data=>assert.equal((await post({update_id:++seq,...data})).status,200)
 const click=data=>update({callback_query:{from:{id:1},message:msg(1,''),id:String(seq),data}})
 const card=async ()=>{
   await update({message:msg(1,'/review')})
   return calls.at(-1)[1]
 }
 const pending=id=>db.prepare('SELECT * FROM inbox WHERE uid=? ORDER BY mid').all(id)
 return {db,env,calls,user,post,msg,update,click,card,pending,failures}
}

test('首次咨询、身份校验、验证、回复、编辑、审核、封禁',async t=>{
 const {db,user,calls,msg,post,update,env}=await setup(t)
 const first=msg(2,'服务器未开通')
 assert.equal((await post({},'/telegram','bad')).status,403)
 await update({message:first})
 assert.equal(user(2).topic,null)
 const click=async (id,data)=>update({callback_query:{from:{id},message:msg(id,''),id:crypto.randomUUID(),data}})
 const task=id=>JSON.parse(user(id).nonce)
 const answer=(id,wrong=false)=>{
   const {key,step,answers,choices}=task(id)
   const value=wrong?choices.find(i=>i!==answers[step]):answers[step]
   return 'quiz:'+key+':'+step+':'+value
 }
 const original=answer(2)
 await click(5,original)
 assert.equal(task(2).step,0)
 await click(2,original)
 assert.equal(task(2).step,1)
 await click(2,original)
 assert.equal(task(2).step,1)
 const second=answer(2)
 await click(2,second)
 assert.equal(user(2).topic,9)
 assert.equal(user(2).nonce,null)
 await click(2,second)
 await post({update_id:2,message:first})
 assert.equal(calls.filter(([method,params])=>method==='sendMessage' && params.text===first.text).length,1)
 const beforeEdit=calls.length
 await update({edited_message:{...first,text:'日赚100'}})
 assert.ok(calls.slice(beforeEdit).every(([,params])=>params.chat_id!==-10))
 await update({message:{from:{id:1},chat:{id:-10},message_id:3,is_topic_message:true,message_thread_id:9,text:'收到'}})
 assert.equal(user(2).trusted,1)
 await update({message:msg(3,'日赚100')})
 assert.equal(user(3).review,1)
 await update({message:msg(1,'/review')})
 assert.match(calls.at(-1)[1].text,/日赚/)
 const block={message:{chat:{id:-10}},data:'block:2',id:'abc'}
 await update({callback_query:{...block,from:{id:4}}})
 assert.equal(user(2).blocked,0)
 await update({callback_query:{...block,from:{id:1}}})
 assert.equal(user(2).blocked,1)
 await update({message:msg(8,'/start')})
 const buttons=calls.at(-1)[1].reply_markup.inline_keyboard.flat()
 assert.equal(new Set(buttons.slice(0,6).map(b=>b.text)).size,6)
 assert.ok(buttons.every(b=>Buffer.byteLength(b.callback_data)<=64))
 const old=answer(8)
 await click(8,old.replace(/:\d+$/,':new'))
 await click(8,old)
 assert.equal(task(8).step,0)
 db.exec('UPDATE users SET expires=1 WHERE id=8')
 await click(8,answer(8))
 assert.equal(user(8).fails,0)
 assert.equal(task(8).step,0)
 await click(8,answer(8,true))
 await update({message:msg(8,'/start')})
 assert.equal(user(8).fails,1)
 await click(8,answer(8,true))
 await click(8,answer(8,true))
 assert.equal(user(8).nonce,null)
 assert.ok(user(8).cooldown>Math.floor(Date.now()/1000)+890)
 await update({message:msg(8,'/start')})
 assert.equal(user(8).nonce,null)
 await update({message:msg(7,'/start')})
 const taskBefore=task(7)
 await click(7,'quiz:'+taskBefore.key+':0:new')
 assert.notEqual(task(7).key,taskBefore.key)
 assert.equal(user(7).fails,0)
 await click(7,answer(7))
 await click(7,answer(7))
 assert.equal(user(7).verified,1)
 assert.equal(user(7).topic,null)
 await click(8,'help')
 assert.equal(user(8).review,1)
 await worker.scheduled({scheduledTime:Date.now()},env)
})

test('网页接入工具绑定、核对、暂停和防止覆盖其他服务',async ()=>{
 const {readFileSync}=await import('node:fs')
 const {runInNewContext}=await import('node:vm')
 const html=readFileSync('telegram.html','utf8')
 const controls=Object.fromEntries([...html.matchAll(/id=(\w+)/g)].map(m=>[m[1],{value:''}]))
 let url=''
 const posts=[]
 const context={
   crypto,URL,URLSearchParams,TextEncoder,
   document:{getElementById:key=>controls[key],querySelectorAll:()=>[]},
   confirm:()=>true,
   fetch:async(address,options)=>{
     assert.equal(new URL(address).origin,'https://api.telegram.org')
     const method=address.split('/').pop()
     const data=Object.fromEntries(options.body)
     posts.push([method,data])
     if(method==='setWebhook') url=data.url
     if(method==='deleteWebhook') url=''
     const results={
       getMe:{username:'testbot',id:3},getWebhookInfo:{url},
       getChat:{is_forum:true,title:'客服'},
       getChatMember:{status:'administrator',can_manage_topics:true}
     }
     return Response.json({ok:true,result:results[method]??true})
   }
 }
 runInNewContext(html.split('<script>')[1].split('</script>')[0],context)
 controls.token.value='3:mock'
 controls.admin.value='123'
 controls.group.value='-10012345'
 controls.host.value='https://demo.example.workers.dev'
 await controls.bind.onclick()
 assert.equal(url,controls.host.value+'/telegram')
 const hook=posts.find(([name])=>name==='setWebhook')[1]
 assert.equal(hook.secret_token,await webhookSecret(controls.token.value))
 assert.ok(JSON.parse(hook.allowed_updates).includes('callback_query'))
 assert.equal(hook.drop_pending_updates,'false')
 await controls.stop.onclick()
 assert.equal(url,'')
 url='https://old.example.com/hook'
 await controls.bind.onclick()
 assert.equal(url,'https://old.example.com/hook')
})

test('人工审核暂存补充消息，管理员看到完整队列，放行后依次转交',async t=>{
 const {msg,update,user,calls,click}=await setup(t)
 await update({message:msg(5,'日赚100')})
 const extra=msg(5,'订单号 123456')
 await update({message:extra})
 assert.match(calls.at(-1)[1].text,/已暂存|已追加/)
 const photo={...msg(5,undefined),photo:[{file_id:'mock'}],caption:'付款截图'}
 await update({message:photo})
 assert.equal(user(5).review,1)
 await update({message:msg(1,'/review')})
 const card=calls.at(-1)[1]
 assert.match(card.text,/订单号 123456/)
 assert.match(card.text,/付款截图/)
 assert.ok(!calls.some(([,p])=>p.chat_id===-10))
 const allow=card.reply_markup.inline_keyboard[0][0].callback_data
 await click(allow)
 const forwarded=calls.filter(([,p])=>p.chat_id===-10 && !p.reply_markup && !p.name)
 assert.deepEqual(forwarded.map(([,p])=>p.text??p.message_id),['日赚100',extra.text,photo.message_id])
 await click(allow)
 assert.equal(calls.filter(([m,p])=>m==='copyMessage' && p.chat_id===-10).length,1)
})

test('空申请、修改、旧卡片和跨用户隔离',async t=>{
 const {update,msg,user,click,card,pending,calls}=await setup(t)
 await update({message:msg(6,'/start')})
 await update({callback_query:{from:{id:6},message:msg(6,''),data:'help',id:'q'}})
 const initial=await card()
 const action=initial.reply_markup.inline_keyboard[0][0].callback_data
 const before=msg(6,'原始订单')
 await update({message:before})
 await click(action)
 assert.equal(user(6).review,1)
 assert.match(calls.at(-1)[1].text,/原始订单/)
 const second=await card()
 await update({edited_message:{...before,text:'更新订单'}})
 await click(second.reply_markup.inline_keyboard[0][0].callback_data)
 assert.equal(user(6).verified,0)
 assert.equal(pending(6)[0].original,'更新订单')
 assert.ok(!calls.some(([,p])=>p.chat_id===-10))
 const last=await card()
 await update({message:msg(9,'日赚1000')})
 await click(last.reply_markup.inline_keyboard[0][0].callback_data)
 assert.equal(user(6).verified,1)
 assert.equal(user(9).review,1)
 assert.equal(pending(9).length,1)
 assert.equal(pending(6).length,0)
 assert.equal(calls.filter(([,p])=>p.text==='更新订单').length,1)
 await click((await card()).reply_markup.inline_keyboard[0][2].callback_data)
 assert.equal(pending(9).length,0)
 assert.equal(user(9).review,0)
})

test('部分转交失败，重新放行仅重试未成功的部分',async t=>{
 const {update,msg,click,user,calls,failures,pending,card}=await setup(t)
 for(const body of ['日赚100','第2条','第3条']) await update({message:msg(2,body)})
 failures.push(([name,p])=>name==='sendMessage' && p.text==='第2条')
 await click((await card()).reply_markup.inline_keyboard[0][0].callback_data)
 assert.equal(user(2).review,1)
 assert.deepEqual(pending(2).map(r=>r.original),['第2条','第3条'])
 await click((await card()).reply_markup.inline_keyboard[0][0].callback_data)
 assert.equal(pending(2).length,0)
 assert.equal(calls.filter(([,p])=>p.chat_id===-10 && p.text==='日赚100').length,1)
 assert.equal(calls.filter(([name])=>name==='createForumTopic').length,1)
})

test('容量与限速明确提示，封禁清队列，七天按最后补充时间清理',async t=>{
 const {update,msg,db,pending,env,click,calls,user,card}=await setup(t)
 await update({message:msg(4,'日赚100')})
 for(let n=1;n<=21;n++){
   if(n===12) {
     assert.equal(pending(4).length,11)
     assert.match(calls.at(-1)[1].text,/未保存/)
     db.exec('UPDATE users SET window=0')
   }
   await update({message:msg(4,'补充'+n)})
 }
 assert.equal(pending(4).length,20)
 assert.match(calls.at(-1)[1].text,/已满/)
 await click((await card()).reply_markup.inline_keyboard[0][1].callback_data)
 assert.equal(user(4).blocked,1)
 assert.equal(pending(4).length,0)
 await update({message:msg(5,'日赚1000')})
 db.exec('UPDATE users SET seen=1 WHERE id=5')
 await update({message:msg(5,'补充信息')})
 await worker.scheduled({scheduledTime:Date.now()},env)
 assert.equal(pending(5).length,2)
 await worker.scheduled({scheduledTime:Date.now()+8*86400000},env)
 assert.equal(pending(5).length,0)
 assert.equal(user(5).review,0)
})
test('验证前补充不会刷新题目，编辑后进入审核，已删除话题恢复转发',async t=>{
 const {update,msg,click,card,pending,calls,user,failures}=await setup(t)
 const first=msg(9,'我的咨询')
 await update({message:first})
 const nonce=user(9).nonce
 await update({message:msg(9,'第二条')})
 assert.equal(user(9).nonce,nonce)
 assert.equal(pending(9).length,2)
 await update({edited_message:{...first,text:'日赚666'}})
 assert.equal(user(9).review,1)
 assert.equal(user(9).nonce,null)
 await click((await card()).reply_markup.inline_keyboard[0][0].callback_data)
 assert.equal(user(9).topic,9)
 failures.push(([method,p])=>method==='sendMessage' && p.text==='话题恢复测试')
 await update({message:msg(9,'话题恢复测试')})
 assert.equal(calls.filter(([name])=>name==='createForumTopic').length,2)
 assert.equal(user(9).pending,null)
 assert.equal(user(9).review,0)
})

test('人工审核翻页、重复消息、卡片越权与中断恢复',async t=>{
 const {update,msg,user,click,card,pending,calls,db}=await setup(t)
 for(let id=10;id<=16;id++) await update({message:msg(id,'日赚100')})
 const page=await card()
 const more=page.reply_markup.inline_keyboard[0][0].callback_data
 assert.match(more,/^page:/)
 await click(more)
 const detail=calls.at(-1)[1]
 assert.match(detail.text,/16/)
 const permit=detail.reply_markup.inline_keyboard[0][0].callback_data
 await update({callback_query:{from:{id:4},message:msg(4,''),data:permit,id:'bad'}})
 assert.equal(user(16).review,1)
 const extra=msg(16,'补充申请')
 await update({message:extra})
 await update({message:extra})
 assert.equal(pending(16).length,2)
 db.exec("UPDATE users SET review=0,verified=1,lease=1,seen=1 WHERE id=16")
 await card()
 assert.equal(user(16).review,1)
 assert.equal(pending(16).length,2)
})

test('旧库自动升级，重复初始化保留单条申请与旧话题',async t=>{
 const {db,update,msg,card,click,calls,pending,env}=await setup(t)
 const {initialize}=await import('./schema.js')
 await initialize(env.DB)
 db.exec(`DROP TABLE inbox;
   INSERT INTO users(id,review,pending,original,topic,seen) VALUES(55,1,2,'旧咨询',77,1);`)
 env.DB={...env.DB}
 await update({message:msg(55,'/start')})
 await initialize({...env.DB})
 assert.equal(pending(55).length,1)
 await click((await card()).reply_markup.inline_keyboard[0][0].callback_data)
 assert.ok(calls.some(([,p])=>p.text==='旧咨询' && p.message_thread_id===77))
 assert.equal(pending(55).length,0)
})

test('首轮答题后全部按序转交，客服回复只进入所属私聊',async t=>{
 const {msg,update,calls,user,pending}=await setup(t)
 await update({message:msg(22,'咨询机器开机问题')})
 const follow=msg(22,'补充订单编号')
 await update({message:follow})
 await update({edited_message:{...follow,text:'更新编号 337'}})
 for(let n=0;n<2;n++) {
   const task=JSON.parse(user(22).nonce)
   const data=['quiz',task.key,task.step,task.answers[task.step]].join(':')
   await update({callback_query:{from:{id:22},message:msg(22,''),id:String(n),data}})
 }
 assert.deepEqual(calls.filter(([,p])=>p.chat_id===-10&&!p.name&&!p.reply_markup).map(([,p])=>p.text),
    ['咨询机器开机问题','更新编号 337'])
 assert.equal(pending(22).length,0)
 const answer={chat:{id:-10},message_id:300,is_topic_message:true,message_thread_id:user(22).topic,text:'已开通'}
 for(const sender of [3,1]) await update({message:{...answer,from:{id:sender}}})
 const replies=calls.filter(([name,p])=>name==='copyMessage' && p.from_chat_id===-10)
 assert.deepEqual(replies.map(([,p])=>p.chat_id),[22])
})

test('审批中途封禁旧卡、媒体说明和放行重放',async t=>{
 const {msg,update,click,card,calls,pending,user}=await setup(t)
 const picture={...msg(44,undefined),photo:[{}],caption:'日赚100'}
 await update({message:picture})
 const old=(await card()).reply_markup.inline_keyboard[0]
 await update({edited_message:{...picture,caption:'修改后的图片说明'}})
 await click(old[1].callback_data)
 assert.equal(user(44).blocked,0)
 assert.equal(pending(44).length,1)
 const current=(await card()).reply_markup.inline_keyboard[0]
 await click(current[0].callback_data)
 await click(current[0].callback_data)
 const media=calls.filter(([op])=>op==='copyMessage')
 assert.equal(media.length,1)
 assert.equal(media[0][1].caption,'修改后的图片说明')
 assert.equal(media[0][1].from_chat_id,44)
})
