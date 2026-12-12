import React, { useCallback } from 'react'
import type { SlidingTierOption } from '@/lib/billing/sliding-addon-tiers'

type SlidingAddonTierPickerProps = {
  groupName: string
  label: string
  tiers: SlidingTierOption[]
  selectedStep: number
  onSelectStep: (step: number) => void
  disabled?: boolean
  formatPrice: (pence: number) => string
  formatAllowance: (tier: SlidingTierOption) => string
}

export default function SlidingAddonTierPicker({
  groupName,
  label,
  tiers,
  selectedStep,
  onSelectStep,
  disabled = false,
  formatPrice,
  formatAllowance,
}: SlidingAddonTierPickerProps) {
  const maxStep = Math.max(0, tiers.length - 1)
  const safeStep = tiers.length === 0 ? 0 : Math.min(Math.max(0, selectedStep), maxStep)
  const selectedTier = tiers[safeStep] ?? null
  const minTier = tiers[0] ?? null
  const maxTier = tiers[maxStep] ?? null

  const valueText =
    selectedTier != null
      ? `${formatPrice(selectedTier.pricePence)}, ${formatAllowance(selectedTier)}`
      : 'No tiers available'

  const sliderId = `${groupName}-tier-slider`
  const readoutId = `${groupName}-tier-readout`

  const handleSliderChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    onSelectStep(Number(event.target.value))
  }

  const handleSliderKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLInputElement>) => {
      if (disabled || tiers.length === 0) return
      if (event.key === 'Home') {
        event.preventDefault()
        onSelectStep(0)
        return
      }
      if (event.key === 'End') {
        event.preventDefault()
        onSelectStep(maxStep)
      }
    },
    [disabled, maxStep, onSelectStep, tiers.length],
  )

  if (tiers.length === 0) {
    return (
      <div
        className="bg-[var(--awb-color2)]/50 border border-[var(--awb-color3)] rounded-xl p-4 text-xs text-[#434549]"
        data-testid={`${groupName}-picker-empty`}
      >
        {label}: pricing unavailable
      </div>
    )
  }

  return (
    <div className="bg-[var(--awb-color2)]/50 border border-[var(--awb-color3)] rounded-xl p-4 space-y-4">
      <p className="text-xs font-bold text-[#260475] px-1">{label}</p>

      <div
        id={readoutId}
        className="text-center px-2 py-3 rounded-xl bg-white border border-[var(--awb-color3)] shadow-xs"
        data-testid={`${groupName}-readout`}
        aria-live="polite"
      >
        <p className="text-2xl sm:text-3xl font-black text-[#212326] tracking-tight">
          {selectedTier ? formatPrice(selectedTier.pricePence) : '—'}
        </p>
        <p className="text-sm font-semibold text-[#434549] mt-1">
          {selectedTier ? formatAllowance(selectedTier) : ''}
        </p>
      </div>

      <div className="space-y-2 px-0.5">
        <input
          id={sliderId}
          type="range"
          min={0}
          max={maxStep}
          step={1}
          value={safeStep}
          disabled={disabled}
          onChange={handleSliderChange}
          onKeyDown={handleSliderKeyDown}
          aria-labelledby={readoutId}
          aria-label={label}
          aria-valuemin={0}
          aria-valuemax={maxStep}
          aria-valuenow={safeStep}
          aria-valuetext={valueText}
          className="w-full h-2.5 rounded-full appearance-none cursor-pointer accent-[#198fd9] bg-[var(--awb-color3)] disabled:opacity-50 disabled:cursor-not-allowed touch-manipulation"
          data-testid={`${groupName}-slider`}
        />
        <div className="flex justify-between gap-3 text-[11px] font-semibold text-[#434549]">
          <span className="text-left min-w-0">
            {minTier ? (
              <>
                <span className="block text-[#212326]">{formatPrice(minTier.pricePence)}</span>
                <span className="block font-medium truncate">{formatAllowance(minTier)}</span>
              </>
            ) : null}
          </span>
          <span className="text-right min-w-0">
            {maxTier ? (
              <>
                <span className="block text-[#212326]">{formatPrice(maxTier.pricePence)}</span>
                <span className="block font-medium truncate">{formatAllowance(maxTier)}</span>
              </>
            ) : null}
          </span>
        </div>
      </div>
    </div>
  )
}