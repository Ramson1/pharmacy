import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Search, X } from 'lucide-react';
import { stockStatus } from '@vitarx/core';
import type { InventoryItemRow } from '../../shared/types';

/**
 * Searchable stock-item selector (autocomplete). Type part of the name, unit or area,
 * or pick from the list. Always shows the live stock on hand so staff pick the right item.
 */
export function ItemPicker({ items, value, onChange, placeholder = 'Search item name…', autoFocus }: {
  items: InventoryItemRow[];
  value: string;
  onChange: (itemId: string) => void;
  placeholder?: string;
  autoFocus?: boolean;
}) {
  const selected = items.find((i) => i.id === value) ?? null;
  const [text, setText] = useState(selected?.name ?? '');
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(0);
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setText(selected?.name ?? '');
  }, [value, selected?.name]);

  useEffect(() => {
    const onDoc = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, []);

  const matches = useMemo(() => {
    const q = text.trim().toLowerCase();
    const list = !q || (selected && q === selected.name.toLowerCase())
      ? items
      : items.filter((i) => i.name.toLowerCase().includes(q) || i.area.toLowerCase().includes(q) || i.unit.toLowerCase().includes(q));
    return list.slice(0, 8);
  }, [items, text, selected]);

  const choose = (item: InventoryItemRow) => {
    onChange(item.id);
    setText(item.name);
    setOpen(false);
    setHi(0);
  };

  const clear = () => {
    onChange('');
    setText('');
    setOpen(true);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setOpen(true);
      setHi((h) => Math.min(matches.length - 1, h + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHi((h) => Math.max(0, h - 1));
    } else if (e.key === 'Enter' && open && matches[hi]) {
      e.preventDefault();
      choose(matches[hi]);
    } else if (e.key === 'Escape') {
      setOpen(false);
    }
  };

  return (
    <div ref={boxRef} style={{ position: 'relative', width: '100%' }}>
      <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
        <Search size={15} style={{ position: 'absolute', left: 12, opacity: 0.55, pointerEvents: 'none' }} />
        <input
          className="input"
          style={{ paddingLeft: 34, paddingRight: 34 }}
          value={text}
          autoFocus={autoFocus}
          placeholder={placeholder}
          spellCheck={false}
          autoComplete="off"
          role="combobox"
          aria-expanded={open}
          aria-autocomplete="list"
          onChange={(e) => { setText(e.target.value); setOpen(true); setHi(0); if (value) onChange(''); }}
          onFocus={() => setOpen(true)}
          onKeyDown={onKeyDown}
        />
        <button
          type="button"
          className="btn btn-ghost btn-icon btn-sm no-drag"
          style={{ position: 'absolute', right: 3 }}
          tabIndex={-1}
          aria-label={value ? 'Clear item' : 'Show item list'}
          onClick={() => (value || text ? clear() : setOpen((o) => !o))}
        >
          {value || text ? <X size={14} /> : <ChevronDown size={14} />}
        </button>
      </div>

      {open && (
        <div
          role="listbox"
          className="glass-strong"
          style={{
            position: 'absolute', top: 'calc(100% + 6px)', left: 0, right: 0, zIndex: 40, padding: 6,
            borderRadius: 16, border: '1px solid var(--border, rgba(120,90,70,0.16))', maxHeight: 280, overflowY: 'auto',
            boxShadow: '0 18px 40px rgba(40,20,10,0.18)',
          }}
        >
          {matches.length === 0 && (
            <div className="muted small" style={{ padding: '8px 10px' }}>
              No stock item matches “{text.trim()}”. Ask a manager to add it first.
            </div>
          )}
          {matches.map((it, idx) => {
            const st = stockStatus(it.qty, it.low_stock);
            const tone = st === 'out' ? 'var(--danger-ink)' : st === 'low' ? '#0f766e' : 'var(--green-ink)';
            return (
              <button
                key={it.id}
                type="button"
                role="option"
                aria-selected={it.id === value}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => choose(it)}
                onMouseEnter={() => setHi(idx)}
                style={{
                  display: 'flex', width: '100%', alignItems: 'center', justifyContent: 'space-between', gap: 10,
                  padding: '8px 10px', borderRadius: 11, border: 'none', cursor: 'pointer', textAlign: 'left',
                  background: idx === hi ? 'var(--surface, rgba(0,0,0,0.05))' : 'transparent',
                  color: 'inherit', font: 'inherit',
                }}
              >
                <span style={{ minWidth: 0 }}>
                  <span className="bold small" style={{ display: 'block' }}>{it.name}</span>
                  <span className="muted small">{it.area || 'Dispensing'} · {it.unit}</span>
                </span>
                <span className="small bold" style={{ color: tone, whiteSpace: 'nowrap' }}>{it.qty} {it.unit} {st === 'out' ? '· out' : st === 'low' ? '· low' : ''}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
