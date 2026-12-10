import { test, expect } from '@playwright/test';
import {
  decideVoiceMinuteGate,
  resolveVoiceGateAllowance,
  voiceGateAllowanceMinutes,
  type VoiceGateBalanceInput,
} from '../../src/lib/telephony/voice-minute-gate';

function dashboardVoiceDisplay(input: VoiceGateBalanceInput) {
  const gate = resolveVoiceGateAllowance(input);
  const allowance = gate.allowanceMinutes;
  const allocated =
    allowance != null ? allowance : gate.balance.allocated;
  const consumed = gate.balance.consumed;
  return {
    bannerLimit: allowance,
    cardAllocated: allocated,
    cardRemaining: Math.max(0, allocated - consumed),
    gateAllowance: decideVoiceMinuteGate({
      balance: gate.balance,
      catalogLimit: input.catalogLimit,
    }).allowanceMinutes,
  };
}

test.describe('voice gate allowance matches dashboard banner and usage card', () => {
  test('pack plus no plan-grant row uses pack plus catalogue minutes (70)', () => {
    const input: VoiceGateBalanceInput = {
      rolloverAllocated: 60,
      rolloverConsumed: 11,
      planMinutes: 10,
      currentPeriodConsumed: 11,
      catalogLimit: 10,
      planVoiceAllocatedInLedger: 0,
      purchasedPackAllocationInLedger: 60,
    };
    const display = dashboardVoiceDisplay(input);
    expect(display.gateAllowance).toBe(70);
    expect(display.bannerLimit).toBe(70);
    expect(display.cardAllocated).toBe(70);
    expect(display.cardRemaining).toBe(59);
    expect(voiceGateAllowanceMinutes(resolveVoiceGateAllowance(input).balance, 10)).toBe(70);
  });

  test('pack plus plan-grant row uses combined ledger total only', () => {
    const input: VoiceGateBalanceInput = {
      rolloverAllocated: 30,
      rolloverConsumed: 12,
      planMinutes: 10,
      currentPeriodConsumed: 12,
      catalogLimit: 10,
      planVoiceAllocatedInLedger: 10,
      purchasedPackAllocationInLedger: 20,
    };
    const display = dashboardVoiceDisplay(input);
    expect(display.gateAllowance).toBe(30);
    expect(display.bannerLimit).toBe(30);
    expect(display.cardAllocated).toBe(30);
    expect(display.cardRemaining).toBe(18);
  });

  test('landline invoice_addon monthly grant is counted in gate and dashboard', () => {
    const input: VoiceGateBalanceInput = {
      rolloverAllocated: 0,
      rolloverConsumed: 0,
      planMinutes: 10,
      currentPeriodConsumed: 5,
      catalogLimit: 10,
      planVoiceAllocatedInLedger: 0,
      purchasedPackAllocationInLedger: 0,
      monthlyAllowanceInLedger: 25,
    };
    const display = dashboardVoiceDisplay(input);
    expect(display.gateAllowance).toBe(25);
    expect(display.bannerLimit).toBe(25);
    expect(display.cardAllocated).toBe(25);
    expect(display.cardRemaining).toBe(20);
    expect(
      decideVoiceMinuteGate({
        balance: resolveVoiceGateAllowance(input).balance,
        catalogLimit: 10,
      }).allowed,
    ).toBe(true);
  });

  test('no pack falls back to plan catalogue minutes', () => {
    const input: VoiceGateBalanceInput = {
      rolloverAllocated: 0,
      rolloverConsumed: 0,
      planMinutes: 10,
      currentPeriodConsumed: 11,
      catalogLimit: 10,
      planVoiceAllocatedInLedger: 0,
      purchasedPackAllocationInLedger: 0,
    };
    const display = dashboardVoiceDisplay(input);
    expect(display.gateAllowance).toBe(10);
    expect(display.bannerLimit).toBe(10);
    expect(display.cardAllocated).toBe(10);
    expect(display.cardRemaining).toBe(0);
    expect(
      decideVoiceMinuteGate({
        balance: resolveVoiceGateAllowance(input).balance,
        catalogLimit: 10,
      }).allowed,
    ).toBe(false);
  });
});