import { NAME_MAX } from "@/lib/validation";
import { TextField } from "./ui";

/* Name and mobile number, the same at registration and in Account. */

type Props = { value: string; error?: string | null; onChange: (v: string) => void; autoFocus?: boolean };

export const NameField = ({ onChange, ...p }: Props) => (
  <TextField label="Your Name" name="name" autoComplete="name" placeholder="First and last name" maxLength={NAME_MAX} onChange={(e) => onChange(e.target.value)} {...p} />
);

export const MobileField = ({ onChange, ...p }: Props) => (
  <TextField label="Mobile Number" name="mobile" type="tel" inputMode="tel" autoComplete="tel-national" placeholder="98290 12345" maxLength={20} className="num" lead={<span className="border-r border-line-strong pr-3 text-soft">+91</span>} onChange={(e) => onChange(e.target.value)} {...p} />
);
