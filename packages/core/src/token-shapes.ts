/** Shapes of the credentials a runner or a probe can hold. A check that finds one names its kind, never its text. */
export const tokenShapes = {
	"github token": /\bgh[pousr]_[A-Za-z0-9]{36}\b/,
	"github fine-grained token": /\bgithub_pat_[A-Za-z0-9_]{50,}/,
	"anthropic key": /\bsk-ant-[A-Za-z0-9_-]{20,}/,
	jwt: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
	"private key": /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
};
