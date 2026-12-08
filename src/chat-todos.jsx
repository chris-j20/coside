import { useRef, useState } from "react"
import { Check, ExternalLink, MoreHorizontal, Trash2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"

function TodoRow({ todo, update, addNext }) {
  const [draft, setDraft] = useState(null)
  const [checking, setChecking] = useState(null)
  const saving = useRef(false)
  const checked = checking ?? todo.done

  async function commit() {
    if (saving.current) return
    const text = draft?.trim()
    if (!text || text === todo.text) {
      setDraft(null)
      return
    }
    saving.current = true
    if (await update({ id: todo.id, text })) setDraft(null)
    saving.current = false
  }

  async function toggle(done) {
    if (checking !== null) return
    setChecking(done)
    await update({ id: todo.id, done })
    setChecking(null)
  }

  return <li className="chat-todo" data-done={checked}>
    <label className="todo-check">
      <input type="checkbox" checked={checked} aria-label={todo.text} onChange={(event) => void toggle(event.target.checked)} />
      <span aria-hidden="true"><Check size={11} strokeWidth={3} /></span>
    </label>
    {checked ? <span className="todo-completed">{todo.text}</span>
      : <input className="todo-text" value={draft ?? todo.text} maxLength={250} aria-label="Todo text"
        onChange={(event) => setDraft(event.target.value)} onBlur={commit}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
          event.preventDefault()
          addNext()
        }} />}
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-xs" className="todo-more" aria-label={`Actions for ${todo.text}`}>
          <MoreHorizontal size={14} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" collisionPadding={8}>
        {todo.coopHref && <DropdownMenuItem asChild>
          <a href={todo.coopHref} target="_blank" rel="noreferrer"><ExternalLink size={14} />View in Coop</a>
        </DropdownMenuItem>}
        <DropdownMenuItem className="todo-delete" onSelect={() => void update({ id: todo.id, deleted: true })}>
          <Trash2 size={14} />Delete
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  </li>
}

export function ChatTodos({ rows, composing, composer, update, addNext }) {
  const [draft, setDraft] = useState("")
  const id = useRef(null)
  const saving = useRef(false)

  async function commit() {
    const text = draft.trim()
    if (!text || saving.current) return
    id.current ??= crypto.randomUUID()
    saving.current = true
    if (await update({ id: id.current, text })) {
      setDraft("")
      id.current = null
    }
    saving.current = false
  }

  return <ul className="chat-todos" aria-label="Chat todos">
    {rows.map((todo) => <TodoRow key={todo.id} todo={todo} update={update} addNext={addNext} />)}
    {composing && <li className="chat-todo todo-composer-row">
      <span className="todo-check todo-check-placeholder" aria-hidden="true"><span /></span>
      <input ref={composer} className="todo-text" aria-label="New todo" placeholder="Add a todo…" maxLength={250}
        value={draft} enterKeyHint="next"
        onChange={(event) => { if (!saving.current) setDraft(event.target.value) }}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
          event.preventDefault()
          void commit()
        }} />
    </li>}
  </ul>
}
