const icons = [
  ['🍎','苹果'], ['☂️','雨伞'], ['🚲','自行车'], ['🐟','鱼'],
  ['🌻','向日葵'], ['🌙','月亮'], ['🍉','西瓜'], ['🔑','钥匙'],
  ['🐘','大象'], ['🏀','篮球'], ['🚗','汽车'], ['🎸','吉他'],
  ['🍌','香蕉'], ['🍇','葡萄'], ['⏰','闹钟'], ['✈️','飞机']
]

function pick(items) {
  const index = crypto.getRandomValues(new Uint32Array(1))[0] % items.length
  return items.splice(index,1)[0]
}

export function challenge() {
  const pool = icons.map((_,index)=>index)
  const choices = Array.from({length:6},()=>pick(pool))
  const remaining = [...choices]
  const answers = [pick(remaining),pick(remaining)]
  const key = crypto.randomUUID()
  return {key,choices,answers,step:0}
}

export function render(task,pending) {
  const [first,second] = task.answers.map(i=>icons[i][1])
  const prompt = task.step===0 ? '请依次点击「'+first+'」和「'+second+'」'
    : '第一步正确，请再点击「'+second+'」'
  const buttons = task.choices.map(i=>({
    text:icons[i][0],callback_data:'quiz:'+task.key+':'+task.step+':'+i
  }))
  return {
    text:prompt+'\n本题有效期 2 分钟。'+(pending?'已暂存咨询，验证后按顺序检查并转交。':''),
    reply_markup:{inline_keyboard:[
      buttons.slice(0,3),buttons.slice(3),
      [{text:'换一题',callback_data:'quiz:'+task.key+':'+task.step+':new'},
       {text:'申请人工接入',callback_data:'help'}]
    ]}
  }
}
