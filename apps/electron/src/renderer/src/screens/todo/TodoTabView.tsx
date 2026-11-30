import { useEffect, useState } from 'react'
import { F, T } from '@/lib/theme'
import { useModel } from '@/lib/observable'
import { doneLast, percentText, type DashboardTodo, type NaviCategory } from '@/data/types'
import { TODO_FILTERS, filterTitle, groupTitle, type TodoTabModel } from '@/models/todo'
import {
  HStack,
  NaviCategoryTag,
  NaviGroupSubtitle,
  NaviLoadingStatus,
  NaviPillButton,
  NaviPromptInput,
  NaviSectionHeader,
  NaviSegmentTabs,
  NaviTabHeader,
  Spacer,
  VStack
} from '@/components/core'
import { ErrorText, NaviCheckbox, NewTodoPanel, TodoAddedPanel, TodoItemRow } from '@/components/shared'
import { Card, DeadlinePanel, PrepAddedPanel, PrepDetailPanel, TodoDetailPanel, WeeklyPrepPanel } from '@/components/todoPanels'
import { NaviAssistantPrompt } from '@/components/AssistantPrompt'
import { WidgetColumns, WidgetLayoutButton, useWidgetLayout } from '@/components/WidgetLayout'

const TODO_WIDGETS = [{ id: 'list', label: '기한별 할 일' }, { id: 'detail', label: '상세 · 흐름' }] as const

/// Figma "10 - 할 일": filter tabs, the deadline-grouped list with a quick-add bar on the
/// left, and a right column that swaps between the overview (오늘의 흐름 + 카테고리), todo
/// detail, deadline picker, new todo, and weekly-prep panels.
export function TodoTabView({ model, onAddCategory, onEditCategory }: { model: TodoTabModel; onAddCategory: () => void; onEditCategory: (category: NaviCategory) => void }) {
  useModel(model)
  const widgets = useWidgetLayout('todo', TODO_WIDGETS)

  useEffect(() => {
    void model.load()
  }, [model])

  const panel = model.panel
  const [expandedTodos, setExpandedTodos] = useState<Set<string>>(new Set())
  const [draggingTodoID, setDraggingTodoID] = useState<string | null>(null)
  const selectTodo = (todo: DashboardTodo) => {
    setExpandedTodos((current) => current.has(todo.id) ? new Set() : todo.subtasks.length ? new Set([todo.id]) : new Set())
    model.set('panel', { kind: 'detail', id: todo.id })
  }
  const overview = () => model.set('panel', { kind: 'overview' })

  const isSelected = (todo: DashboardTodo) => (panel.kind === 'detail' || panel.kind === 'deadline') && panel.id === todo.id

  const rightPanel = (() => {
    switch (panel.kind) {
      case 'overview':
        return <TodoOverviewPanels model={model} onAddCategory={onAddCategory} onEditCategory={onEditCategory} />
      case 'detail': {
        const todo = model.todo(panel.id)
        return todo ? <TodoDetailPanel model={model} todo={todo} /> : <TodoOverviewPanels model={model} onAddCategory={onAddCategory} onEditCategory={onEditCategory} />
      }
      case 'deadline': {
        const todo = model.todo(panel.id)
        if (!todo) return null
        return (
          <DeadlinePanel
            key={todo.id}
            initial={todo.dueAt ?? new Date()}
            onCancel={() => model.set('panel', { kind: 'detail', id: todo.id })}
            onApply={(date) => {
              model.setDeadline(date, todo.id)
              model.set('panel', { kind: 'detail', id: todo.id })
            }}
          />
        )
      }
      case 'newTodo':
        return (
          <NewTodoPanel
            categories={model.categories}
            onCreateCategory={(name) => model.createCategory(name)}
            initialDraft={model.makeDraft()}
            onCancel={overview}
            onSave={async (draft) => model.set('panel', { kind: 'todoAdded', todo: await model.addTodo(draft) })}
          />
        )
      case 'todoAdded':
        return <TodoAddedPanel todo={panel.todo} onClose={overview} onOpenTodos={overview} />
      case 'prep':
        return <WeeklyPrepPanel model={model} />
      case 'prepDetail': {
        const suggestion = model.suggestions.find((s) => s.id === panel.id)
        if (!suggestion) return null
        return (
          <PrepDetailPanel
            key={suggestion.id}
            categories={model.categories}
            initial={suggestion}
            onCancel={() => model.set('panel', { kind: 'prep' })}
            onAdd={(s) => model.addSuggestion(s)}
          />
        )
      }
      case 'prepAdded':
        return <PrepAddedPanel added={panel.suggestions} onClose={overview} />
    }
  })()

  const emptyMessage = model.searchText ? '검색 결과가 없어요.' : '할 일이 없어요. 아래 입력창이나 "새 할 일"로 추가해 보세요.'
  const groupedTodos = model.groupedTodos
  const afterOverdue = groupedTodos.findIndex((section) => section.group !== 'overdue')
  const todayInsertIndex = afterOverdue < 0 ? groupedTodos.length : afterOverdue
  const sections = draggingTodoID && ['all', 'today', 'thisWeek'].includes(model.filter) && !groupedTodos.some((section) => section.group === 'today')
    ? [...groupedTodos.slice(0, todayInsertIndex),
      { group: 'today' as const, todos: [] },
      ...groupedTodos.slice(todayInsertIndex)]
    : groupedTodos

  return (
    <VStack spacing={8} style={{ height: '100%' }}>
      <NaviTabHeader title="할 일" searchPrompt="할 일 검색" searchText={model.searchText} onSearchChange={(t) => model.set('searchText', t)} />
      <HStack spacing={10}>
        <NaviSegmentTabs items={TODO_FILTERS} selection={model.filter} onSelect={(f) => model.set('filter', f)} title={(f) => filterTitle[f]} />
        <Spacer />
        <WidgetLayoutButton control={widgets} />
        <NaviPillButton title="이번 주 미리 준비" size="compact" onClick={() => model.openPrep()} />
        <NaviPillButton title="새 할 일" icon="IconPlus" style="primary" size="compact" onClick={() => model.set('panel', { kind: 'newTodo' })} />
      </HStack>

      <WidgetColumns id="todo" initialLeft={74} visible={panel.kind === 'overview' || widgets.visible.includes('detail') ? widgets.visible : [...widgets.visible, 'detail']} style={{ paddingBottom: 6 }} panels={{ list:
        <VStack spacing={8} style={{ flex: 1, minWidth: 0 }}>
          <VStack spacing={20} style={{ flex: 1, minHeight: 0, padding: '15px 20px', background: T.cardWhite, borderRadius: 10 }}>
            <HStack>
              <span style={{ ...F.heading(18), color: T.ink }}>기한별 할 일</span>
              <Spacer />
              <span style={{ ...F.body(12), color: T.grayText, padding: '5px 0' }}>
                미완료 {model.openCount} · 완료 {model.doneCount}
              </span>
            </HStack>
            <VStack spacing={20} className="scroll" style={{ flex: 1, minHeight: 0 }} onDragStart={(event) => setDraggingTodoID(event.dataTransfer.getData('application/x-navi-todo') || null)} onDragEnd={() => setDraggingTodoID(null)}>
              {model.errorMessage && <ErrorText>{model.errorMessage}</ErrorText>}
              {model.isLoading && groupedTodos.length === 0 && <NaviLoadingStatus message="할 일을 불러오는 중…" compact />}
              {!model.isLoading && model.groupedTodos.length === 0 && (
                <span style={{ ...F.body(12), color: T.grayText, padding: '8px 10px', background: T.itemBackground, borderRadius: 5 }}>
                  {emptyMessage}
                </span>
              )}
              {sections.map((section) => (
                <VStack key={section.group} spacing={10}
                  onDragOver={section.group === 'today' ? (event) => { if (event.dataTransfer.types.includes('application/x-navi-todo') || event.dataTransfer.types.includes('text/plain')) event.preventDefault() } : undefined}
                  onDrop={section.group === 'today' ? (event) => { const id = event.dataTransfer.getData('application/x-navi-todo') || event.dataTransfer.getData('text/plain'); if (id) { event.preventDefault(); model.moveToToday(id); setDraggingTodoID(null) } } : undefined}>
                  <NaviGroupSubtitle title={groupTitle[section.group]} count={section.todos.length} isAlert={section.group === 'overdue'} />
                  {section.group === 'today' && section.todos.length === 0 && draggingTodoID && <div style={{ ...F.body(11), color: T.purple, background: T.lavender, border: `1px dashed ${T.purple}`, borderRadius: 6, padding: '12px 16px' }}>여기에 놓으면 기한이 오늘로 바뀝니다</div>}
                  {section.todos.map((todo) => (
                    <VStack key={todo.id} spacing={4} style={isSelected(todo) && todo.subtasks.length > 0 && expandedTodos.has(todo.id) ? { background: T.lavender, border: `1px solid ${T.purple}`, borderRadius: 6, paddingBottom: 4 } : undefined}>
                    <TodoItemRow
                      key={todo.id}
                      todo={todo}
                      meta={model.meta(todo)}
                      isSelected={isSelected(todo)}
                      groupedSelection={isSelected(todo) && todo.subtasks.length > 0 && expandedTodos.has(todo.id)}
                      onToggle={() => model.toggle(todo.id)}
                      onOpen={() => selectTodo(todo)}
                      onClick={() => selectTodo(todo)}
                      onDropTodo={(dragged, position) => model.move(dragged, todo.id, position)}
                    />
                    {expandedTodos.has(todo.id) && doneLast(todo.subtasks).map((subtask) => (
                      <div key={subtask.id} onClick={() => model.set('panel', { kind: 'detail', id: todo.id })} style={{ ...F.body(12), color: subtask.isDone ? T.grayText : T.ink, display: 'flex', alignItems: 'center', gap: 9, padding: '6px 12px 6px 52px', textAlign: 'left', textDecoration: subtask.isDone ? 'line-through' : undefined, cursor: 'pointer' }}>
                        <button type="button" aria-label={`${subtask.title} ${subtask.isDone ? '완료 취소' : '완료'}`} onClick={(event) => { event.stopPropagation(); model.toggleSubtask(subtask.id, todo.id) }}><NaviCheckbox isChecked={subtask.isDone} /></button>
                        {subtask.title}
                      </div>
                    ))}
                    </VStack>
                  ))}
                </VStack>
              ))}
            </VStack>
          </VStack>
          <NaviPromptInput prompt="- [ ] 할 일을 입력하세요  /기한  #카테고리" action="enter" onSubmit={(text) => model.quickAdd(text)} />
        </VStack>
      , detail: <VStack spacing={10} style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
          <VStack spacing={10} style={{ flex: 1, minHeight: 0 }}>
            {rightPanel}
          </VStack>
          <NaviAssistantPrompt prompt="내가 놓친 할 일이 있어?" />
        </VStack> }} />
    </VStack>
  )
}

function caption(done: number, total: number): string {
  if (total === 0) return '오늘 할 일이 아직 없어요.'
  if (done === total) return '오늘 할 일을 모두 끝냈어요!'
  if (done * 2 >= total) return '오늘 할 일을 절반 끝냈어요.'
  if (done === 0) return '오늘 할 일을 시작해 볼까요?'
  return '오늘 할 일을 하나씩 끝내고 있어요.'
}

/// Overview: 오늘의 흐름 + 카테고리.
function TodoOverviewPanels({ model, onAddCategory, onEditCategory }: { model: TodoTabModel; onAddCategory: () => void; onEditCategory: (category: NaviCategory) => void }) {
  const { done, total } = model.todayProgress
  const fraction = total === 0 ? 0 : done / total
  return (
    <VStack spacing={10}>
      <Card spacing={15}>
        <NaviSectionHeader title="오늘의 흐름" tag={`${done}/${total} 완료`} />
        <VStack spacing={5} style={{ paddingRight: 24 }}>
          <span style={{ ...F.title(28), color: T.purple }}>{percentText(model.todayProgress)}</span>
          <VStack spacing={10}>
            <span style={{ ...F.body(12), color: T.grayText }}>{caption(done, total)}</span>
            <div style={{ height: 8, borderRadius: 4, background: T.itemBackground, overflow: 'hidden' }}>
              <div style={{ height: 8, borderRadius: 4, background: T.purple, width: `${fraction * 100}%` }} />
            </div>
          </VStack>
        </VStack>
      </Card>
      <Card spacing={20}>
        <HStack>
          <span style={{ ...F.heading(18), color: T.ink }}>카테고리</span>
          <Spacer />
          <NaviPillButton title="추가" icon="IconPlus" onClick={onAddCategory} />
        </HStack>
        <VStack spacing={10}>
          {model.categories.length === 0 && <span style={{ ...F.body(12), color: T.grayText }}>카테고리를 추가해 할 일을 나눠 보세요.</span>}
          {model.categories.map((category) => (
            <button
              key={category.id}
              type="button"
              title="눌러서 이름·색상 바꾸기"
              onClick={() => onEditCategory(category)}
              className="category-row"
              style={{ display: 'flex', alignItems: 'center', padding: '4px 10px', borderRadius: 8, width: '100%' }}
            >
              <NaviCategoryTag category={category} fontSize={11} />
              <Spacer />
              <span style={{ ...F.body(12), color: T.grayText, marginRight: 8 }}>{model.count(category)}</span>
              <span style={{ ...F.body(10, 'medium'), color: T.graySecondary }}>편집</span>
            </button>
          ))}
        </VStack>
      </Card>
    </VStack>
  )
}
