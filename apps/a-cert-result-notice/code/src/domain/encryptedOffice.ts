// 보안(민감도) 레이블로 암호화된 Office 파일 알아보기.
// 암호화된 .xlsx·.docx는 zip(PK)이 아니라 OLE 복합 문서(D0 CF 11 E0 A1 B1 1A E1)로 저장되고,
// 안에 EncryptedPackage · \x06DataSpaces/…/DRMEncryptedDataSpace 스트림이 있다(스트림 이름은 UTF-16LE).
// backend/convert_real_inputs.py encrypted_office_problem과 같은 규칙·문구다.

export const OLE_SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

export const ENCRYPTED_OFFICE_MESSAGE = "보안(민감도) 레이블로 암호화된 파일이라 읽을 수 없습니다. 레이블을 암호화 없는 등급으로 바꿔 저장한 뒤 다시 올리세요.";
export const OLE_OFFICE_MESSAGE = "암호화됐거나 예전 Office 형식(.xls·.doc)으로 저장된 파일이라 읽을 수 없습니다. 보안(민감도) 레이블이 붙어 있으면 암호화 없는 등급으로 바꾸고, .xlsx·.docx로 다시 저장한 뒤 올리세요.";

const MARKERS = ["EncryptedPackage", "DRMEncrypted"];

function startsWithOle(bytes: Uint8Array): boolean {
  return bytes.length >= OLE_SIGNATURE.length && OLE_SIGNATURE.every((b, i) => bytes[i] === b);
}

function encode(text: string, wide: boolean): Uint8Array {
  const out = new Uint8Array(text.length * (wide ? 2 : 1));
  for (let i = 0; i < text.length; i++) out[wide ? i * 2 : i] = text.charCodeAt(i);
  return out;
}

function contains(bytes: Uint8Array, needle: Uint8Array): boolean {
  const first = needle[0];
  const last = bytes.length - needle.length;
  outer: for (let i = bytes.indexOf(first); i !== -1 && i <= last; i = bytes.indexOf(first, i + 1)) {
    for (let j = 1; j < needle.length; j++) if (bytes[i + j] !== needle[j]) continue outer;
    return true;
  }
  return false;
}

/** OLE 서명으로 시작하면 "encrypted"(암호화 표시 스트림이 보일 때) 또는 "ole"(그 밖의 OLE 문서), 아니면 null */
export function officeContainerKind(bytes: Uint8Array): "encrypted" | "ole" | null {
  if (!startsWithOle(bytes)) return null;
  const found = MARKERS.some(marker => contains(bytes, encode(marker, true)) || contains(bytes, encode(marker, false)));
  return found ? "encrypted" : "ole";
}

/** zip이 아닌 Office 파일을 읽을 수 없는 이유. 보통의 .xlsx·.docx(zip)이면 null */
export function encryptedOfficeProblem(bytes: Uint8Array): string | null {
  const kind = officeContainerKind(bytes);
  return kind === "encrypted" ? ENCRYPTED_OFFICE_MESSAGE : kind === "ole" ? OLE_OFFICE_MESSAGE : null;
}
