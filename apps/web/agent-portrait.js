import { button, h, portrait, tool } from "./ui.js"
import { dismiss, popup } from "./popup.js"

const symbols = ["🤖","👾","🦊","🐼","🐙","🐝","🦉","🐳","🧠","🧩","🎨","🛠️","💻","🧪","🔎","📚","🚀","⚡","⭐","🌙"]

export function agentPortrait(name, initial, change) {
  const face = tool("更换头像", "bot", null, "agent-avatar")
  face.classList.add("studio-avatar")
  let value = initial
  const error = h("small", {role:"alert"})
  const file = h("input", {type:"file",hidden:true,accept:"image/png,image/jpeg,image/webp"})
  const draw = () => face.replaceChildren(portrait({name:name.value,avatar:value}))
  const choose = next => {
    dismiss()
    error.textContent = ""
    value = next
    change()
    face.focus()
  }
  file.onchange = async () => {
    const source = file.files[0]
    file.value = ""
    if (!source) return
    if (source.size > 4194304 || !["image/png","image/jpeg","image/webp"].includes(source.type)) {
      error.textContent = "请选择 4 MB 以内的 PNG、JPEG 或 WebP 图片。"
      return
    }
    try {
      const image = await createImageBitmap(source)
      const size = Math.min(image.width,image.height)
      const canvas = h("canvas", {width:80,height:80})
      canvas.getContext("2d",{alpha:false}).drawImage(image,(image.width-size)/2,(image.height-size)/2,size,size,0,0,80,80)
      image.close()
      if (face.isConnected) choose(canvas.toDataURL("image/webp", .82))
    } catch { error.textContent = "图片读取失败，请换一张重试。" }
  }
  const picker = popup(face, h("div", "avatar-options",
    h("div","avatar-symbols",symbols.map(s=>button(s,null,()=>choose(s),"quiet"))),
    button("上传图片","plus",()=>file.click(),"nav-link"),
    button("移除头像","cross",()=>choose(null),"nav-link"),
    error,file))
  return { picker, draw, get value() {return value}, restore(next){ value = next } }
}
