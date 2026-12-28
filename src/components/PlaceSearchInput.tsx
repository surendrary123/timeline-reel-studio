import { useEffect, useRef, useState } from 'react';
import { MapPin, Search } from 'lucide-react';
import { searchPlacesWorldwide, type PlaceSearchResult } from '../engine/placeSearchService';

interface PlaceSearchInputProps {
  id: string;
  label: string;
  selectedName: string;
  onSelect: (place: PlaceSearchResult) => void;
  placeholder?: string;
}

export function PlaceSearchInput({
  id,
  label,
  selectedName,
  onSelect,
  placeholder = 'Search any village, town, or city…',
}: PlaceSearchInputProps) {
  const [query, setQuery] = useState(selectedName);
  const [results, setResults] = useState<PlaceSearchResult[]>([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const focusedRef = useRef(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  // Sync display when parent auto-chains From = previous To
  useEffect(() => {
    if (!focusedRef.current) {
      setQuery(selectedName);
    }
  }, [selectedName]);

  useEffect(() => {
    if (!focusedRef.current || query.trim().length < 2) {
      setResults([]);
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setLoading(true);
      const hits = await searchPlacesWorldwide(query, 7, controller.signal);
      if (!controller.signal.aborted) {
        setResults(hits);
        setLoading(false);
        setOpen(true);
      }
    }, 260);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query]);

  useEffect(() => {
    const onOutside = (ev: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(ev.target as Node)) {
        setOpen(false);
        focusedRef.current = false;
        setQuery(selectedName);
      }
    };
    document.addEventListener('mousedown', onOutside);
    return () => document.removeEventListener('mousedown', onOutside);
  }, [selectedName]);

  return (
    <div className="field-group" ref={containerRef} style={{ position: 'relative' }}>
      <label className="field-label" htmlFor={id}>
        {label}
      </label>
      <div style={{ position: 'relative' }}>
        <input
          id={id}
          type="text"
          className="text-input"
          style={{ paddingLeft: 28 }}
          value={query}
          placeholder={placeholder}
          autoComplete="off"
          onFocus={() => {
            focusedRef.current = true;
            if (results.length > 0) setOpen(true);
          }}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
        />
        <Search
          size={12}
          color="#64748b"
          style={{ position: 'absolute', left: 9, top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none' }}
        />
      </div>

      {open && (loading || results.length > 0) && (
        <div
          style={{
            position: 'absolute',
            top: '100%',
            left: 0,
            right: 0,
            marginTop: 4,
            background: 'var(--bg-panel)',
            border: '1px solid var(--border-strong)',
            borderRadius: 8,
            boxShadow: '0 14px 34px rgba(0,0,0,0.65)',
            zIndex: 40,
            maxHeight: 200,
            overflowY: 'auto',
          }}
        >
          {loading && results.length === 0 && (
            <div style={{ padding: '8px 10px', fontSize: 11, color: 'var(--text-muted)' }}>
              Searching villages, towns &amp; cities…
            </div>
          )}
          {results.map((item) => (
            <button
              key={item.id}
              type="button"
              style={{
                width: '100%',
                display: 'flex',
                alignItems: 'flex-start',
                gap: 7,
                padding: '7px 10px',
                border: 'none',
                borderBottom: '1px solid var(--border-subtle)',
                background: 'transparent',
                color: 'var(--text-primary)',
                textAlign: 'left',
                cursor: 'pointer',
                fontSize: 11,
              }}
              onMouseDown={(e) => {
                e.preventDefault();
                focusedRef.current = false;
                setQuery(item.displayLabel);
                setOpen(false);
                setResults([]);
                onSelect(item);
              }}
            >
              <MapPin size={12} color="#00f5d4" style={{ flexShrink: 0, marginTop: 2 }} />
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 700 }}>{item.name}</div>
                {item.subtitle && (
                  <div style={{ fontSize: 10, color: 'var(--text-muted)' }}>{item.subtitle}</div>
                )}
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
