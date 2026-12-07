// Obsidian 1.15.1 exposes these editor hooks at runtime. The test:layout script exercises them.
import type { Extension, StateField, Text } from '@codemirror/state'
import type { EditorSuggest, Workspace } from 'obsidian'
import { StateField as Field } from '@codemirror/state'
import { type DecorationSet, EditorView } from '@codemirror/view'

declare module 'obsidian' {
  interface App {
    mobileNavbar?: { onScroll?: (scroller: HTMLElement, position: number) => void }
  }
  interface MarkdownView {
    editMode: MarkdownSubView & {
      sourceMode: boolean
      livePreviewPlugin?: Extension[]
      getDynamicExtensions: () => Extension[]
      triggerClickableToken: (token: { type: string, text: string, displayText?: string }, destination?: PaneType | boolean) => void
    }
    titleEl: HTMLElement
    inlineTitleEl: HTMLElement
    titleParentEl?: HTMLElement
    loadFrontmatter: (text: string) => void
  }
  interface MarkdownPreviewView { show: () => void }
  interface WorkspaceLeaf { pinned?: boolean, working?: boolean, updateHeader: () => void }
}

export function prioritize<T>(workspace: Workspace, suggest: EditorSuggest<T>) {
  const { suggests } = (workspace as Workspace & { editorSuggest: { suggests: unknown[] } }).editorSuggest
  const index = suggests.indexOf(suggest)
  if (index > 0)
    suggests.unshift(...suggests.splice(index, 1))
}

export function acceptSelected<T>(suggest: EditorSuggest<T>, event: KeyboardEvent) {
  return (suggest as EditorSuggest<T> & { suggestions: { useSelectedItem: (e: KeyboardEvent) => boolean } }).suggestions.useSelectedItem(event)
}

export function adaptBlocks(live: Extension[], transform: (set: DecorationSet, doc: Text) => DecorationSet) {
  // Each editor owns its field. Preserve its native value and filter only what CodeMirror mounts.
  type BlockField = StateField<DecorationSet> & { provides: Extension }
  const blocks = live.find((ext): ext is BlockField => ext instanceof Field && 'provides' in ext
    && Array.isArray(ext.provides) && ext.provides.some((p: unknown) => typeof p === 'object' && p !== null && 'facet' in p && p.facet === EditorView.decorations))
  if (blocks)
    blocks.provides = EditorView.decorations.compute([blocks, 'doc'], state => transform(state.field(blocks), state.doc))
  return Boolean(blocks)
}
