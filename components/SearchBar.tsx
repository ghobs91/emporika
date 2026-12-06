'use client';

import { useState, useRef, useEffect } from 'react';
import { Search, ArrowUp } from 'lucide-react';

interface SearchBarProps {
  onSearch: (query: string) => void;
  isLoading?: boolean;
  placeholder?: string;
  /** Seeds the input, e.g. the query already present in a results URL. */
  initialQuery?: string;
  /** 'large' is used by the centered hero search on the empty state */
  size?: 'default' | 'large';
}

export default function SearchBar({
  onSearch,
  isLoading,
  placeholder = 'Search for anything...',
  initialQuery = '',
  size = 'default',
}: SearchBarProps) {
  const isLarge = size === 'large';
  const [query, setQuery] = useState(initialQuery);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // Keep the field in step with the URL (back/forward, shared links) without
  // fighting the user while they type. Adjusting state during render — rather
  // than in an effect — is the documented way to react to a changed prop.
  const [syncedQuery, setSyncedQuery] = useState(initialQuery);
  if (syncedQuery !== initialQuery) {
    setSyncedQuery(initialQuery);
    setQuery(initialQuery);
  }

  // Auto-resize textarea
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [query]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (query.trim()) {
      onSearch(query.trim());
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement | HTMLInputElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (query.trim()) {
        onSearch(query.trim());
      }
    }
  };

  return (
    <form onSubmit={handleSubmit} className="w-full min-w-0">
      <div
        className={`relative flex min-w-0 items-center gap-2 sm:gap-3 bg-white dark:bg-[#1a1a1a] border border-gray-200 dark:border-gray-700 shadow-sm hover:border-gray-300 dark:hover:border-gray-600 focus-within:border-blue-500 dark:focus-within:border-blue-400 focus-within:ring-1 focus-within:ring-blue-500/20 transition-all ${
          isLarge
            ? 'rounded-3xl px-6 py-4 shadow-lg dark:border-gray-600'
            : 'rounded-full px-3.5 py-2 sm:px-4'
        }`}
      >
        {/* On a 390px viewport the leading icon plus the submit button and gaps
            were eating ~100px of a 220px bar. The magnifier is decoration; the
            submit arrow keeps the affordance. */}
        <Search
          className={`text-gray-400 dark:text-gray-500 shrink-0 ${isLarge ? '' : 'hidden sm:block'}`}
          size={isLarge ? 24 : 18}
        />
        {isLarge ? (
          <textarea
            ref={textareaRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={placeholder}
            rows={1}
            disabled={isLoading}
            className="w-full min-w-0 self-center resize-none bg-transparent text-lg md:text-xl text-gray-900 dark:text-white placeholder:text-gray-400 dark:placeholder:text-gray-500 focus:outline-none leading-normal py-0"
          />
        ) : (
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={placeholder}
            disabled={isLoading}
            // `min-w-0` lets the field shrink inside the flex row instead of
            // forcing the siblings out; an input never wraps, so the value
            // stays on one line however narrow it gets.
            className="w-full min-w-0 flex-1 bg-transparent text-base text-gray-900 dark:text-white placeholder:text-gray-400 dark:placeholder:text-gray-500 focus:outline-none"
          />
        )}
        <button
          type="submit"
          disabled={isLoading || !query.trim()}
          className={`shrink-0 rounded-full bg-blue-600 hover:bg-blue-700 disabled:bg-gray-200 dark:disabled:bg-gray-700 disabled:opacity-50 flex items-center justify-center text-white transition-colors ${
            isLarge ? 'w-11 h-11' : 'w-8 h-8'
          }`}
          aria-label="Search"
        >
          <ArrowUp size={isLarge ? 20 : 15} />
        </button>
      </div>
    </form>
  );
}
