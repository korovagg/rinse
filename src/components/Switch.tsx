interface SwitchProps {
  checked: boolean;
  disabled?: boolean;
  /** Accessible name of the switch (what it toggles). */
  label: string;
  onChange: (checked: boolean) => void;
}

/** Accessible on/off switch (`role="switch"`), styled as a small pill. */
export function Switch({ checked, disabled = false, label, onChange }: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      title={label}
      disabled={disabled}
      className={checked ? "switch switch-on" : "switch"}
      onClick={() => onChange(!checked)}
    >
      <span className="switch-thumb" aria-hidden="true" />
    </button>
  );
}
