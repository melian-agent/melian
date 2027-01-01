// Shapes of the credentials a runner or a probe can hold. A check that finds one names its kind, never its text.
// None asks for a word boundary before it: a newline written as `\n`, in JSON or in a script, puts a letter there.
export const tokenShapes = {
	"github token": /gh[pousr]_[A-Za-z0-9]{36}\b/,
	"github fine-grained token": /github_pat_[A-Za-z0-9_]{50,}/,
	"anthropic key": /sk-ant-[A-Za-z0-9_-]{20,}/,
	jwt: /eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
	"private key": /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
};
