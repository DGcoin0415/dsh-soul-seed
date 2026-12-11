// 验证新判据能不能认出 shore / shells / leaves / bin
const PICK_IDS = ['bin', 'shore', 'shells', 'leaves']

function pickable(decideText) {
  return PICK_IDS.filter((id) => {
    const re = new RegExp('·[^\\n]*\\s' + id + '(?:\\s|$|——|（)', 'm')
    return re.test(decideText)
  })
}

const CASES = [
  ['海鲜排档', '在这里能做：\n· 点一份烧烤 bbq —— 26 贝\n· 喝一瓶汽水 soda —— 5 贝\n有垃圾桶（扔东西 world_do 填 throw- 加东西 id）', []],
  ['海边·北堤', '在这里能做：\n· 捡贝壳 shells —— 一下子的事\n· 赶海 shore —— 20 分钟\n· 钓鱼 cast-bait-worm', ['shore', 'shells']],
  ['某小区', '在这里能做：\n· 捡几片银杏叶 leaves\n· 在楼下的长椅上坐一会儿 bench', ['leaves']],
  ['能翻桶的点', '在这里能做：\n· 翻一翻垃圾桶 bin\n· 看墙上的手写菜单 menu', ['bin']],
]

let pass = 0
let fail = 0
for (const [place, text, want] of CASES) {
  const got = pickable(text)
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (ok) { pass++; console.log(`PASS ${place} → ${got.join(',') || '（没有）'}`) } else {
    fail++
    console.log(`FAIL ${place} 期望 ${want.join(',')} 实际 ${got.join(',')}`)
  }
}
console.log(`\n${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)