'use client'

import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import {
  BUSINESS_CATEGORY_SEARCH_MIN,
  FEATURED_BUSINESS_CATEGORIES,
  type FeaturedBusinessCategory,
} from '@/lib/business-category-featured'

type BusinessCategoryPickerProps = {
  categoryId: string
  categoryName: string
  onChange: (category: FeaturedBusinessCategory | null) => void
  variant?: 'register' | 'settings'
  testIdPrefix?: string
}

const fieldClass = {
  register:
    'w-full bg-white border border-[#CBD5E1] text-[#0F172A] rounded-xl px-4 py-3 focus:outline-none focus:border-[#7E5FBB] focus:ring-2 focus:ring-[#7E5FBB]/20 transition-all text-sm font-medium',
  settings:
    'w-full h-[50px] bg-white border border-[#f2f3f5] rounded-[6px] px-3.5 py-2 text-sm text-[#212326] focus:outline-none focus:border-[#198fd9]',
} as const

const labelClass = {
  register: 'block text-xs font-bold text-[#1E293B] mb-1.5 uppercase tracking-wider',
  settings: 'block text-xs font-semibold text-[#212326] mb-1.5',
} as const

export default function BusinessCategoryPicker({
  categoryId,
  categoryName,
  onChange,
  variant = 'register',
  testIdPrefix = 'business-category',
}: BusinessCategoryPickerProps) {
  const listId = useId()
  const searchId = useId()
  const commonId = useId()
  const [query, setQuery] = useState(categoryName || '')
  const [options, setOptions] = useState<FeaturedBusinessCategory[]>([])
  const [open, setOpen] = useState(false)
  const [activeIndex, setActiveIndex] = useState(0)
  const [statusText, setStatusText] = useState(`Type at least ${BUSINESS_CATEGORY_SEARCH_MIN} characters, then choose a match.`)
  const requestRef = useRef(0)
  const selectedNameRef = useRef(categoryName)

  useEffect(() => {
    selectedNameRef.current = categoryName
    if (categoryName) setQuery(categoryName)
  }, [categoryId, categoryName])

  useEffect(() => {
    const trimmed = query.trim()
    if (selectedNameRef.current && trimmed === selectedNameRef.current) {
      setOptions([])
      setOpen(false)
      return
    }
    if (trimmed.length < BUSINESS_CATEGORY_SEARCH_MIN) {
      setOptions([])
      setOpen(false)
      setStatusText(
        trimmed.length === 0
          ? `Type at least ${BUSINESS_CATEGORY_SEARCH_MIN} characters, then choose a match.`
          : `Type at least ${BUSINESS_CATEGORY_SEARCH_MIN} characters.`,
      )
      return
    }
    const requestId = requestRef.current + 1
    requestRef.current = requestId
    const timer = window.setTimeout(async () => {
      try {
        const response = await fetch(`/api/business-categories?q=${encodeURIComponent(trimmed)}`)
        const body = await response.json().catch(() => ({}))
        if (requestRef.current !== requestId) return
        if (!response.ok || !Array.isArray(body.categories)) {
          setOptions([])
          setOpen(false)
          setStatusText(typeof body.error === 'string' ? body.error : 'Category search is unavailable. Choose a popular business category, or try again.')
          return
        }
        const next = body.categories.filter(
          (row: { id?: unknown; name?: unknown }) => typeof row.id === 'string' && typeof row.name === 'string',
        ) as FeaturedBusinessCategory[]
        setOptions(next)
        setActiveIndex(0)
        setOpen(true)
        setStatusText(next.length === 0 ? 'No matching categories.' : `${next.length} matching categories.`)
      } catch {
        if (requestRef.current !== requestId) return
        setOptions([])
        setOpen(false)
        setStatusText('Category search is unavailable. Choose a popular business category, or try again.')
      }
    }, 200)

    return () => window.clearTimeout(timer)
  }, [query])

  const choose = (category: FeaturedBusinessCategory) => {
    selectedNameRef.current = category.name
    onChange(category)
    setQuery(category.name)
    setOpen(false)
    setOptions([])
    setStatusText(`Selected ${category.name}.`)
  }

  const handleQueryChange = (value: string) => {
    setQuery(value)
    if (categoryId && value.trim() !== categoryName) {
      onChange(null)
    }
  }

  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      if (!open || options.length === 0) return
      setActiveIndex((index) => (index + 1) % options.length)
      return
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      if (!open || options.length === 0) return
      setActiveIndex((index) => (index - 1 + options.length) % options.length)
      return
    }
    if (event.key === 'Home' && open) {
      event.preventDefault()
      setActiveIndex(0)
      return
    }
    if (event.key === 'End' && open) {
      event.preventDefault()
      setActiveIndex(Math.max(options.length - 1, 0))
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      setOpen(false)
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      const option = open ? options[activeIndex] : undefined
      if (option) choose(option)
    }
  }

  const featuredValue = FEATURED_BUSINESS_CATEGORIES.some((row) => row.id === categoryId) ? categoryId : ''

  return (
    <div className="space-y-3">
      <div>
        <label className={labelClass[variant]} htmlFor={commonId}>
          Popular business categories
        </label>
        <select
          id={commonId}
          data-testid={`${testIdPrefix}-common`}
          value={featuredValue}
          onChange={(event) => {
            const next = FEATURED_BUSINESS_CATEGORIES.find((row) => row.id === event.target.value)
            if (!next) {
              onChange(null)
              setQuery('')
              return
            }
            choose(next)
          }}
          className={fieldClass[variant]}
        >
          <option value="">Choose a popular business category</option>
          {FEATURED_BUSINESS_CATEGORIES.map((category) => (
            <option key={category.id} value={category.id}>
              {category.name}
            </option>
          ))}
        </select>
        <p className="text-[11px] text-slate-500 mt-1.5 leading-snug">
          These are Google Business Profile categories used in the UK. Hairdresser is Google&apos;s UK name for a hair salon.
        </p>
      </div>

      <div>
        <label className={labelClass[variant]} htmlFor={searchId}>
          Search all categories
        </label>
        <input
          id={searchId}
          data-testid={`${testIdPrefix}-search`}
          type="text"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={listId}
          aria-activedescendant={open && options[activeIndex] ? `${listId}-opt-${activeIndex}` : undefined}
          value={query}
          autoComplete="off"
          spellCheck={false}
          placeholder="Type at least 3 characters, for example dental"
          onChange={(event) => handleQueryChange(event.target.value)}
          onKeyDown={handleSearchKeyDown}
          onBlur={() => {
            window.setTimeout(() => setOpen(false), 150)
          }}
          className={fieldClass[variant]}
        />
        <p className="text-[11px] text-slate-500 mt-1.5 leading-snug" aria-live="polite">
          {statusText} You need to choose a listed category. A typed name on its own is not saved.
        </p>
        {open && options.length > 0 && (
          <ul
            id={listId}
            role="listbox"
            aria-label="Matching Google categories"
            className="mt-2 max-h-52 overflow-y-auto rounded-xl border border-[#EBE7F2] bg-white shadow-md"
          >
            {options.map((option, index) => {
              const selected = option.id === categoryId || index === activeIndex
              return (
                <li
                  key={option.id}
                  id={`${listId}-opt-${index}`}
                  role="option"
                  aria-selected={index === activeIndex}
                  className={`px-3 py-2 text-sm cursor-pointer ${selected ? 'bg-[#F4EFFC] text-[#260475] font-semibold' : 'text-[#0F172A]'}`}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => choose(option)}
                  onMouseEnter={() => setActiveIndex(index)}
                >
                  {option.name}
                </li>
              )
            })}
          </ul>
        )}
      </div>

      {categoryId && categoryName && (
        <p className="text-xs font-semibold text-[#260475]" data-testid={`${testIdPrefix}-selected`}>
          Selected category: {categoryName}
          <button
            type="button"
            className="ml-2 underline font-bold"
            onClick={() => {
              onChange(null)
              setQuery('')
              setStatusText(`Type at least ${BUSINESS_CATEGORY_SEARCH_MIN} characters, then choose a match.`)
            }}
          >
            Clear
          </button>
        </p>
      )}
    </div>
  )
}
