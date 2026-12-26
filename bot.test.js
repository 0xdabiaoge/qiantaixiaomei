import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {readFileSync} from 'node:fs'
import worker,{classify} from './worker.js'
import {createHmac} from 'node:crypto'

test('广告及正常咨询',()=>{
 assert.equal(classify({caption:'招代理 @sales123'}).risky,true)
 assert.equal(classify({text:'example.com 无法访问'}).risky,false)
 assert.equal(classify({text:'日赚100 联系 @aaaaaa'}).risky,true)
})
test('首次咨询、身份校验、验证、回复、编辑、审核、封禁',async t=>{
 const db=new DatabaseSync(':memory:')
 db.exec(readFileSync('schema.sql','utf8').replace(/^\uFEFF/,''))
 const DB={prepare:q=>({bind:(...args)=>{
   const s=db.prepare(q)
   return {first:()=>s.get(...args),run:()=>({meta:s.run(...args)}),all:()=>({results:s.all(...args)})}
 }}),batch:async list=>Promise.all(list.map(s=>s.run()))}
 const env={DB,BOT_TOKEN:'mock',ADMIN_ID:'1',ADMIN_GROUP_ID:'-10',WEBHOOK_SECRET:'secret'}
 const calls=[]
 const user=id=>db.prepare('select * from users where id=?').get(id)
 t.mock.method(globalThis,'fetch',async (url,o)=>{
   if(url.includes('siteverify')) return Response.json({success:true,hostname:'test.local',action:'contact',cdata:user(2).nonce})
   calls.push([url.split('/').pop(),JSON.parse(o.body)])
   return Response.json({ok:true,result:{message_thread_id:9}})
 })
 const post=(body,path='/telegram',secret='secret')=>worker.fetch(new Request('https://test.local'+path,{
   method:'POST',headers:{'X-Telegram-Bot-Api-Secret-Token':secret},body:JSON.stringify(body)
 }),env)
 let seq=0
 const msg=(id,text)=>({from:{id},chat:{type:'private',id},text,message_id:++seq})
 const update=async data=>assert.equal((await post({update_id:++seq,...data})).status,200)
 const first=msg(2,'服务器未开通')
 assert.equal((await post({},'/telegram','bad')).status,403)
 await update({message:first})
 assert.equal(user(2).topic,null)
 const nonce=user(2).nonce
 const params=new URLSearchParams({auth_date:String(Math.floor(Date.now()/1000)),user:'{"id":2}'})
 const key=createHmac('sha256','WebAppData').update('mock').digest()
 const hash=createHmac('sha256',key).update(decodeURIComponent(params.toString()).replace('&','\n')).digest('hex')
 params.set('hash',hash)
 const data={raw:params.toString(),token:'mock',nonce}
 assert.equal((await post({...data,raw:data.raw+'x'},'/verify')).status,403)
 assert.equal((await post(data,'/verify')).status,200)
 assert.equal(user(2).topic,9)
 assert.equal((await post(data,'/verify')).status,403)
 await post({update_id:seq,message:first})
 assert.equal(calls.filter(([method,params])=>method==='sendMessage' && params.text===first.text).length,1)
 await update({edited_message:{...first,text:'日赚100'}})
 assert.equal(calls.at(-1)[1].chat_id,2)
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
 await worker.scheduled({scheduledTime:Date.now()},env)
})

