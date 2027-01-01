package app.polaris.wear

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import org.json.JSONObject

/** The watch's key, sealed with a key that never leaves the Android Keystore; the server's address beside it. */
object Store {
    private const val ALIAS = "polaris.watch"

    private fun prefs(context: Context) = context.getSharedPreferences("watch", Context.MODE_PRIVATE)

    private fun key(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey(ALIAS, null) as? SecretKey)?.let { return it }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(
            KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .build()
        )
        return generator.generateKey()
    }

    fun api(context: Context): Api? {
        val saved = prefs(context)
        val origin = saved.getString("origin", null) ?: return null
        val sealed = saved.getString("token", null) ?: return null
        return try {
            val parts = sealed.split(":").map { Base64.decode(it, Base64.NO_WRAP) }
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, parts[0]))
            Api(origin, String(cipher.doFinal(parts[1])))
        } catch (unreadable: Exception) {
            null
        }
    }

    fun signIn(context: Context, origin: String, token: String) {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key())
        val data = cipher.doFinal(token.toByteArray())
        val sealed = Base64.encodeToString(cipher.iv, Base64.NO_WRAP) + ":" + Base64.encodeToString(data, Base64.NO_WRAP)
        prefs(context).edit().putString("origin", origin).putString("token", sealed).apply()
    }

    fun signOut(context: Context) {
        prefs(context).edit().remove("token").remove("waiting").apply()
    }

    fun waiting(context: Context): Int = prefs(context).getInt("waiting", 0)

    fun noteWaiting(context: Context, count: Int) {
        prefs(context).edit().putInt("waiting", count).apply()
    }

    /** Ask about a code until it is accepted, turned away or runs out. True once signed in. Blocking. */
    fun claim(context: Context, origin: String, deviceCode: String, pollMs: Long, stopped: () -> Boolean): Boolean {
        val open = Api(origin, null)
        while (!stopped()) {
            val answer = open.postJson("authorize/claim", JSONObject().put("deviceCode", deviceCode))
            when (answer.optString("status")) {
                "approved" -> {
                    signIn(context, origin, answer.getString("token"))
                    return true
                }
                "pending" -> Thread.sleep(pollMs.coerceAtLeast(1000))
                else -> return false
            }
        }
        return false
    }
}
