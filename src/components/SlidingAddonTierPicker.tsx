import React from 'react'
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
  return (
    <fieldset className="bg-[var(--awb-color2)]/50 border border-[var(--awb-color3)] rounded-xl p-4 space-y-3">
      <legend className="text-xs font-bold text-[#260475] px-1">{label}</legend>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2" role="radiogroup" aria-label={label}>
        {tiers.map((tier) => {
          const selected = tier.stepIndex === selectedStep
          const inputId = `${groupName}-tier-${tier.stepIndex}`
          return (
            <label
              key={tier.stepIndex}
              htmlFor={inputId}
              className={`flex items-start gap-3 rounded-lg border p-3 cursor-pointer transition-colors ${
                selected
                  ? 'border-[#198fd9] bg-white shadow-xs ring-2 ring-[#198fd9]/30'
                  : 'border-[var(--awb-color3)] bg-white/80 hover:border-[#198fd9]/50'
              } ${disabled ? 'opacity-50 cursor-not-allowed' : ''}`}
            >
              <input
                id={inputId}
                type="radio"
                name={groupName}
                className="mt-1 h-4 w-4 accent-[#198fd9]"
                checked={selected}
                disabled={disabled}
                onChange={() => onSelectStep(tier.stepIndex)}
                aria-label={`${formatPrice(tier.pricePence)}, ${formatAllowance(tier)}`}
              />
              <span className="flex flex-col text-left">
                <span className="text-sm font-extrabold text-[#212326]">{formatPrice(tier.pricePence)}</span>
                <span className="text-xs font-medium text-[#434549]">{formatAllowance(tier)}</span>
              </span>
            </label>
          )
        })}
      </div>
    </fieldset>
  )
}