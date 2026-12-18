import test from "node:test"
import assert from "node:assert/strict"
import { createCipheriv, createDecipheriv } from "node:crypto"
import forge from "node-forge"

// 使用 Node 原生加密作为独立参照，验证 AES 工具依赖的默认 128-bit tag
// 及 Base64(12-byte IV + ciphertext + 16-byte tag) 格式。
const plaintext = "RayM 安全升级：中文、Emoji 🔐\nAES-GCM"
const iv = Buffer.from("00112233445566778899aabb", "hex")

function nativeEncrypt(key) {
    const cipher = createCipheriv(`aes-${key.length * 8}-gcm`, key, iv)
    const ciphertext = Buffer.concat([
        cipher.update(plaintext, "utf8"),
        cipher.final(),
    ])
    return { ciphertext, tag: cipher.getAuthTag() }
}

for (const keyLength of [16, 24, 32]) {
    test(`AES-${keyLength * 8}-GCM 加密保持与原生实现及现有密文格式兼容`, () => {
        const key = Buffer.alloc(keyLength, keyLength)
        const expected = nativeEncrypt(key)
        const cipher = forge.cipher.createCipher("AES-GCM", key.toString("latin1"))
        cipher.start({ iv: iv.toString("latin1") })
        cipher.update(forge.util.createBuffer(plaintext, "utf8"))
        assert.equal(cipher.finish(), true)

        const ciphertext = Buffer.from(cipher.output.getBytes(), "latin1")
        const tag = Buffer.from(cipher.mode.tag.getBytes(), "latin1")
        assert.deepEqual(ciphertext, expected.ciphertext)
        assert.deepEqual(tag, expected.tag)
        assert.equal(tag.length, 16)

        const payload = Buffer.concat([iv, ciphertext, tag]).toString("base64")
        const decoded = Buffer.from(payload, "base64")
        const decipher = createDecipheriv(
            `aes-${keyLength * 8}-gcm`, key, decoded.subarray(0, 12),
        )
        decipher.setAuthTag(decoded.subarray(-16))
        const recovered = Buffer.concat([
            decipher.update(decoded.subarray(12, -16)),
            decipher.final(),
        ])
        assert.equal(recovered.toString("utf8"), plaintext)
    })

    test(`AES-${keyLength * 8}-GCM 能解密原生实现生成的既有格式密文`, () => {
        const key = Buffer.alloc(keyLength, keyLength)
        const { ciphertext, tag } = nativeEncrypt(key)
        const payload = Buffer.concat([iv, ciphertext, tag]).toString("base64")
        const decoded = Buffer.from(payload, "base64")
        const decipher = forge.cipher.createDecipher("AES-GCM", key.toString("latin1"))
        decipher.start({
            iv: decoded.subarray(0, 12).toString("latin1"),
            tag: decoded.subarray(-16).toString("latin1"),
        })
        decipher.update(forge.util.createBuffer(decoded.subarray(12, -16).toString("latin1")))
        assert.equal(decipher.finish(), true)
        assert.equal(forge.util.decodeUtf8(decipher.output.getBytes()), plaintext)
    })
}

test("AES-GCM 拒绝被篡改的密文、认证标签及错误密钥", () => {
    const key = Buffer.alloc(16, 16)
    const { ciphertext, tag } = nativeEncrypt(key)
    for (const changed of ["ciphertext", "tag", "key"]) {
        const candidate = {
            key: Buffer.from(key),
            ciphertext: Buffer.from(ciphertext),
            tag: Buffer.from(tag),
        }
        candidate[changed][0] ^= 1
        const decipher = forge.cipher.createDecipher("AES-GCM", candidate.key.toString("latin1"))
        decipher.start({ iv: iv.toString("latin1"), tag: candidate.tag.toString("latin1") })
        decipher.update(forge.util.createBuffer(candidate.ciphertext.toString("latin1")))
        assert.equal(decipher.finish(), false, `${changed} 被篡改后不应通过认证`)
    }
})

test("GHSA-5cwg-6vw7-rj6p：拒绝使认证标签失效的非法 tagLength", () => {
    // 页面采用默认 tagLength；此用例防止后续依赖回退到可绕过认证的版本。
    // https://github.com/advisories/GHSA-5cwg-6vw7-rj6p
    const key = Buffer.alloc(16, 16).toString("latin1")
    for (const tagLength of [0, "0", false, "", 7, 129]) {
        const decipher = forge.cipher.createDecipher("AES-GCM", key)
        assert.throws(
            () => decipher.start({ iv: iv.toString("latin1"), tag: "", tagLength }),
            /Invalid tag length/,
            `非法 tagLength=${JSON.stringify(tagLength)} 必须被拒绝`,
        )
    }
})
