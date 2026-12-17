/**
 * ============================================================================
 * คอมโพเนนต์มาตรฐาน Searchable ComboBox สำหรับระบบ Sam_Att V2 Standalone
 * ไฟล์: frontend/src/components/common/SearchableComboBox.tsx
 * ============================================================================
 * หน้าที่หลัก:
 * 1. รองรับการพิมพ์ค้นหาทั้งภาษาไทยและภาษาอังกฤษแบบบางส่วน (Partial Search / Case-Insensitive)
 *    ค้นหาได้ทั้งจากชื่อ, นามสกุล, รหัสบุคลากร (person_id), รหัสสแกน (fingle_id), คำอธิบายย่อย และคีย์เวิร์ด
 * 2. รองรับการใช้คีย์บอร์ดครบถ้วน: ArrowDown, ArrowUp, Enter, Escape, Tab
 * 3. มีปุ่มล้างค่าที่เลือก (Clear Selection) และแสดงข้อความ "ไม่พบข้อมูลที่ค้นหา" เมื่อไม่มีรายการตรงกัน
 * 4. รองรับการพิมพ์ภาษาไทย (Thai IME) อย่างลื่นไหลโดยตัวอักษรไม่เพี้ยน
 * 5. ใช้ Semantic CSS Tokens รองรับ Light Mode & Dark Mode อย่างสมบูรณ์
 */
import React, { useState, useRef, useEffect, useMemo, useId, useCallback } from 'react';
import { ChevronDown, Search, X, Check } from 'lucide-react';

export interface ComboBoxOption {
  value: string;
  label: string;
  subLabel?: string;
  badge?: string;
  keywords?: string | string[];
  disabled?: boolean;
}

export interface SearchableComboBoxProps {
  options: ComboBoxOption[];
  value: string;
  onChange: (nextValue: string) => void;
  placeholder?: string;
  searchPlaceholder?: string;
  emptyMessage?: string;
  allowClear?: boolean;
  clearOptionLabel?: string;
  clearOptionValue?: string;
  disabled?: boolean;
  ariaLabel?: string;
  id?: string;
  className?: string;
  compact?: boolean;
}

/**
 * ฟังก์ชันคัดกรองรายการใน SearchableComboBox (Export สำหรับ Automated Unit Testing)
 */
export function filterComboBoxOptions(
  options: ComboBoxOption[],
  rawQuery: string
): ComboBoxOption[] {
  const q = String(rawQuery || '')
    .trim()
    .toLowerCase();
  if (!q) return options;

  const tokens = q.split(/\s+/).filter(Boolean);

  return options.filter((opt) => {
    const kwList = Array.isArray(opt.keywords)
      ? opt.keywords
      : opt.keywords
        ? [opt.keywords]
        : [];
    const haystack = [
      opt.label,
      opt.subLabel || '',
      opt.badge || '',
      opt.value,
      ...kwList,
    ]
      .join(' ')
      .toLowerCase();

    return tokens.every((tk) => haystack.includes(tk));
  });
}

export function SearchableComboBox({
  options,
  value,
  onChange,
  placeholder = 'เลือกรายการ...',
  searchPlaceholder = 'พิมพ์ชื่อหรือรหัสเพื่อค้นหา...',
  emptyMessage = 'ไม่พบข้อมูลที่ค้นหา',
  allowClear = true,
  clearOptionLabel,
  clearOptionValue = '',
  disabled = false,
  ariaLabel,
  id,
  className = '',
  compact = false,
}: SearchableComboBoxProps) {
  const generatedId = useId();
  const comboId = id || `searchable-combobox-${generatedId}`;
  const listboxId = `${comboId}-listbox`;

  const [open, setOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const [fixedPos, setFixedPos] = useState<{
    top?: number;
    bottom?: number;
    left: number;
    width: number;
    maxHeight: number;
  } | null>(null);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLDivElement | null>(null);
  const dropdownRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  const updateDropdownPosition = useCallback(() => {
    if (typeof window === 'undefined' || !triggerRef.current) {
      setFixedPos(null);
      return;
    }
    const rect = triggerRef.current.getBoundingClientRect?.();
    const vh = window.innerHeight;
    const vw = window.innerWidth;
    if (
      !rect ||
      typeof vh !== 'number' ||
      typeof vw !== 'number' ||
      (rect.top === 0 && rect.bottom === 0 && rect.left === 0 && rect.right === 0)
    ) {
      setFixedPos(null);
      return;
    }

    const desiredWidth = Math.min(Math.max(rect.width, 260), Math.min(vw * 0.92, 420));
    const clampedLeft = Math.max(8, Math.min(rect.left, vw - desiredWidth - 8));
    const spaceBelow = vh - rect.bottom - 12;
    const spaceAbove = rect.top - 12;

    if (spaceBelow < 220 && spaceAbove > spaceBelow) {
      setFixedPos({
        bottom: Math.max(8, vh - rect.top + 6),
        left: clampedLeft,
        width: desiredWidth,
        maxHeight: Math.max(140, Math.min(280, spaceAbove - 56)),
      });
    } else {
      setFixedPos({
        top: rect.bottom + 6,
        left: clampedLeft,
        width: desiredWidth,
        maxHeight: Math.max(140, Math.min(280, spaceBelow - 56)),
      });
    }
  }, []);

  const selectedOption = useMemo(
    () => options.find((o) => String(o.value) === String(value)) || null,
    [options, value]
  );

  const filteredOptions = useMemo(
    () => filterComboBoxOptions(options, searchQuery),
    [options, searchQuery]
  );

  useEffect(() => {
    if (!open) {
      setFixedPos(null);
      return;
    }
    updateDropdownPosition();
    const handleOutsideClick = (event: MouseEvent) => {
      const target = event.target as Node;
      const inContainer = containerRef.current && containerRef.current.contains(target);
      const inDropdown = dropdownRef.current && dropdownRef.current.contains(target);
      if (!inContainer && !inDropdown) {
        setOpen(false);
        setSearchQuery('');
      }
    };
    const handleReposition = () => updateDropdownPosition();
    document.addEventListener('mousedown', handleOutsideClick);
    window.addEventListener('resize', handleReposition);
    window.addEventListener('scroll', handleReposition, true);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      window.removeEventListener('resize', handleReposition);
      window.removeEventListener('scroll', handleReposition, true);
    };
  }, [open, updateDropdownPosition]);

  useEffect(() => {
    if (open) {
      const idx = filteredOptions.findIndex((o) => String(o.value) === String(value));
      setHighlightedIndex(idx >= 0 ? idx : 0);
      window.setTimeout(() => {
        searchInputRef.current?.focus();
      }, 15);
    }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    setHighlightedIndex(0);
  }, [searchQuery]);

  function handleSelectOption(optValue: string) {
    onChange(optValue);
    setOpen(false);
    setSearchQuery('');
  }

  function handleClear(e: React.MouseEvent) {
    e.stopPropagation();
    onChange(clearOptionValue);
    setSearchQuery('');
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if (disabled) return;
    if (!open) {
      if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        setOpen(true);
      }
      return;
    }

    if (e.key === 'Escape') {
      e.preventDefault();
      setOpen(false);
      setSearchQuery('');
      return;
    }

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (filteredOptions.length > 0) {
        setHighlightedIndex((prev) => (prev + 1) % filteredOptions.length);
      }
      return;
    }

    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (filteredOptions.length > 0) {
        setHighlightedIndex((prev) => (prev - 1 + filteredOptions.length) % filteredOptions.length);
      }
      return;
    }

    if (e.key === 'Enter') {
      e.preventDefault();
      const target = filteredOptions[highlightedIndex];
      if (target && !target.disabled) {
        handleSelectOption(target.value);
      }
    }
  }

  const hasClearableSelection =
    allowClear && value !== clearOptionValue && value !== '' && Boolean(selectedOption);

  return (
    <div
      ref={containerRef}
      className={`relative ${className || 'w-full sm:w-auto min-w-[210px]'}`}
      onKeyDown={handleKeyDown}
    >
      <div
        ref={triggerRef}
        id={comboId}
        role="combobox"
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-controls={listboxId}
        aria-label={ariaLabel || placeholder}
        tabIndex={disabled ? -1 : 0}
        onClick={() => {
          if (!disabled) setOpen((prev) => !prev);
        }}
        className={`ent-input flex items-center justify-between gap-2 w-full select-none ${
          compact ? 'min-h-[34px] py-1 px-2.5 text-[13px]' : 'min-h-[38px] py-1.5 px-3 text-[13.5px]'
        } ${
          disabled
            ? 'opacity-60 cursor-not-allowed bg-[var(--iw-surface-2)]'
            : 'cursor-pointer bg-[var(--iw-surface)]'
        }`}
      >
        <div className="truncate flex items-center gap-1.5 min-w-0">
          {selectedOption ? (
            <>
              <span className="font-medium text-[var(--iw-text)] truncate">{selectedOption.label}</span>
              {selectedOption.badge && (
                <span className="text-[11.5px] font-mono text-[var(--iw-primary-deep)] bg-[var(--iw-primary-soft)] px-1.5 py-0.5 rounded shrink-0">
                  {selectedOption.badge}
                </span>
              )}
            </>
          ) : (
            <span className="text-[var(--iw-text-muted)] truncate">{clearOptionLabel || placeholder}</span>
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {hasClearableSelection && !disabled && (
            <button
              type="button"
              onClick={handleClear}
              aria-label="ล้างค่าที่เลือก"
              title="ล้างค่าที่เลือก"
              className="p-0.5 rounded hover:bg-[var(--iw-primary-soft)] text-[var(--iw-text-muted)] hover:text-[var(--iw-text)] cursor-pointer"
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          )}
          <ChevronDown
            className={`w-4 h-4 text-[var(--iw-text-muted)] transition-transform ${open ? 'rotate-180' : ''}`}
            aria-hidden="true"
          />
        </div>
      </div>

      {open && !disabled && (
        <div
          ref={dropdownRef}
          id={listboxId}
          role="listbox"
          aria-label={ariaLabel || placeholder}
          style={
            fixedPos
              ? {
                  position: 'fixed',
                  top: fixedPos.top,
                  bottom: fixedPos.bottom,
                  left: fixedPos.left,
                  width: fixedPos.width,
                  zIndex: 90,
                }
              : undefined
          }
          className={`${
            fixedPos ? '' : 'absolute z-50 mt-1.5 w-full min-w-[260px] max-w-[92vw] sm:max-w-[420px]'
          } rounded-xl border border-[var(--iw-border-strong)] bg-[var(--iw-surface)] shadow-lg overflow-hidden`}
        >
          <div className="p-2 border-b border-[var(--iw-border)] bg-[var(--iw-surface-2)]">
            <div className="relative">
              <Search
                className="w-3.5 h-3.5 text-[var(--iw-text-muted)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                ref={searchInputRef}
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={searchPlaceholder}
                aria-label={searchPlaceholder}
                className="w-full rounded-lg border border-[var(--iw-border-strong)] bg-[var(--iw-surface)] pl-8 pr-7 py-1.5 text-[13px] text-[var(--iw-text)] placeholder:text-[var(--iw-text-muted)] focus:outline-none focus:border-[var(--iw-primary)]"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="ล้างคำค้นหา"
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--iw-text-muted)] hover:text-[var(--iw-text)] cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              )}
            </div>
          </div>

          <div ref={listRef} className="max-h-64 overflow-y-auto divide-y divide-[var(--iw-border)]">
            {clearOptionLabel && !searchQuery.trim() && (
              <button
                type="button"
                role="option"
                aria-selected={value === clearOptionValue}
                onClick={() => handleSelectOption(clearOptionValue)}
                className={`w-full px-3 py-2 text-left text-[13px] flex items-center justify-between gap-2 hover:bg-[var(--iw-surface-hover)] cursor-pointer ${
                  value === clearOptionValue
                    ? 'bg-[var(--iw-primary-soft)] font-semibold text-[var(--iw-primary-deep)]'
                    : 'text-[var(--iw-text-secondary)]'
                }`}
              >
                <span>{clearOptionLabel}</span>
                {value === clearOptionValue && (
                  <Check className="w-3.5 h-3.5 text-[var(--iw-primary)] shrink-0" />
                )}
              </button>
            )}

            {filteredOptions.length === 0 ? (
              <div className="px-3.5 py-5 text-center text-[13px] text-[var(--iw-text-muted)]">
                {emptyMessage}
              </div>
            ) : (
              filteredOptions.map((opt, idx) => {
                const isSelected = String(opt.value) === String(value);
                const isHighlighted = idx === highlightedIndex;
                return (
                  <button
                    key={`${opt.value}-${idx}`}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    disabled={opt.disabled}
                    onMouseEnter={() => setHighlightedIndex(idx)}
                    onClick={() => !opt.disabled && handleSelectOption(opt.value)}
                    className={`w-full px-3 py-2 text-left transition-colors flex items-start justify-between gap-2 cursor-pointer ${
                      isSelected
                        ? 'bg-[var(--iw-primary-soft)] text-[var(--iw-primary-deep)]'
                        : isHighlighted
                          ? 'bg-[var(--iw-surface-hover)] text-[var(--iw-text)]'
                          : 'bg-[var(--iw-surface)] text-[var(--iw-text)]'
                    } ${opt.disabled ? 'opacity-50 cursor-not-allowed' : ''}`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className={`text-[13px] ${isSelected ? 'font-bold' : 'font-medium'} truncate`}>
                          {opt.label}
                        </span>
                        {opt.badge && (
                          <span className="text-[11px] font-mono text-[var(--iw-primary-deep)] bg-[var(--iw-primary-soft)] px-1.5 py-0.5 rounded">
                            {opt.badge}
                          </span>
                        )}
                      </div>
                      {opt.subLabel && (
                        <div className="text-[11.5px] text-[var(--iw-text-muted)] truncate mt-0.5">
                          {opt.subLabel}
                        </div>
                      )}
                    </div>
                    {isSelected && <Check className="w-4 h-4 text-[var(--iw-primary)] shrink-0 mt-0.5" />}
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
