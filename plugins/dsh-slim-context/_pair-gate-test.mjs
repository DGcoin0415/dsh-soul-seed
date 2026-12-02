import { _internals } from "./lib/fold-rounds.mjs"
const { pairCoverage } = _internals
const E = (role, extra) => ({ message: { role, ...extra } })
const toolMsg = (id) => E("tool", { toolCallId: id, content: [{ type: "text", text: "x" }] })
const asst = (ids, text = "") => E("assistant", { content: [...(text ? [{ type: "text", text }] : []), ...ids.map((id) => ({ type: "tool-call", id }))] })

const cases = [
  ["成对", [asst(["c1"]), toolMsg("c1")], true],
  ["只有结果", [toolMsg("c1")], false],
  ["调用没结果", [asst(["c1"])], false],
  ["只带文字", [asst([], "hi")], true],
  ["重复结果也算成对", [asst(["c1"]), toolMsg("c1"), toolMsg("c1")], true],
]
let fail = 0
for (const [name, list, want] of cases) {
  const got = pairCoverage(list, 0, list.length - 1).ok
  if (got !== want) { fail++; console.log("FAIL", name, "want", want, "got", got) }
  else console.log("PASS", name, "=>", got)
}
console.log(fail === 0 ? "PAIR-GATE OK" : "PAIR-GATE FAILED")
process.exit(fail === 0 ? 0 : 1)
