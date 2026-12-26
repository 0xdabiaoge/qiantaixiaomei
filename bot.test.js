import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import worker,{classify,webhookSecret} from './worker.js'

test('广告及正常咨询',()=>{
 assert.equal(classify({caption:'招代理 @sales123'}).risky,true)
 assert.equal(classify({text:'example.com 无法访问'}).risky,false)
 assert.equal(classify({text:'日赚100 联系 @aaaaaa'}).risky,true)
})
test('首次咨询、身份校验、验证、回复、编辑、审核、封禁',async t=>{
 const db=new DatabaseSync(':memory:')
 const DB={prepare:q=>({run:()=>db.prepare(q).run(),bind:(...args)=>{
   const s=db.prepare(q)
   return {first:()=>s.get(...args),run:()=>({meta:s.run(...args)}),all:()=>({results:s.all(...args)})}
 }}),batch:async list=>Promise.all(list.map(s=>s.run()))}
 const env={DB,BOT_TOKEN:'mock',ADMIN_ID:'1',ADMIN_GROUP_ID:'-10'}
 const calls=[]
 const user=id=>db.prepare('select * from users where id=?').get(id)
 t.mock.method(globalThis,'fetch',async (url,o)=>{
   calls.push([url.split('/').pop(),JSON.parse(o.body)])
   return Response.json({ok:true,result:{message_thread_id:9}})
 })
 const auth=await webhookSecret(env.BOT_TOKEN)
 const post=(body,path='/telegram',secret=auth)=>worker.fetch(new Request('https://test.local'+path,{
   method:'POST',headers:{'X-Telegram-Bot-Api-Secret-Token':secret},body:JSON.stringify(body)
 }),env)
 let seq=0
 const msg=(id,text)=>({from:{id},chat:{type:'private',id},text,message_id:++seq})
 const update=async data=>assert.equal((await post({update_id:++seq,...data})).status,200)
 const first=msg(2,'服务器未开通')
 assert.equal((await post({},'/telegram','bad')).status,403)
 await update({message:first})
 assert.equal(user(2).topic,null)
 const click=async (id,data)=>update({callback_query:{from:{id},message:msg(id,''),id:String(seq),data}})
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
 await post({update_id:seq,message:first})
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
