package app.polaris.wear

import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import org.json.JSONArray
import org.json.JSONObject

class ApiError(val status: Int, val text: Int, val said: String?) : Exception()

/** The watch's calls. Only `/api/v1/watch`, with the watch's own key. Blocking: call it off the main thread. */
class Api(val origin: String, private val token: String?) {
    private fun open(path: String, body: ByteArray?, type: String): HttpURLConnection {
        val connection = URL("$origin/api/v1/watch/$path").openConnection() as HttpURLConnection
        connection.instanceFollowRedirects = false
        connection.connectTimeout = 15_000
        connection.readTimeout = 60_000
        connection.setRequestProperty("User-Agent", "PolarisWatch/1.0 (Wear OS)")
        if (token != null) connection.setRequestProperty("Authorization", "Bearer $token")
        if (body != null) {
            connection.requestMethod = "POST"
            connection.doOutput = true
            connection.setRequestProperty("Content-Type", type)
            connection.outputStream.use { it.write(body) }
        }
        return connection
    }

    private fun <T> call(path: String, body: ByteArray?, type: String, read: (HttpURLConnection) -> T): T {
        var connection: HttpURLConnection? = null
        try {
            connection = open(path, body, type)
            val status = connection.responseCode
            if (status !in 200..299) {
                val raw = connection.errorStream?.use { String(it.readBytes()) } ?: ""
                val said = try {
                    JSONObject(raw)
                } catch (notJson: Exception) {
                    JSONObject()
                }
                throw ApiError(
                    status,
                    errorText(status, said.optString("error").ifEmpty { null }),
                    said.optString("message").ifEmpty { null }
                )
            }
            return read(connection)
        } catch (offline: IOException) {
            throw ApiError(0, R.string.error_offline, null)
        } finally {
            connection?.disconnect()
        }
    }

    private fun bytes(path: String, body: ByteArray?, type: String = "application/json"): ByteArray =
        call(path, body, type) { it.inputStream.use { stream -> stream.readBytes() } }

    private fun json(raw: ByteArray): JSONObject = try {
        JSONObject(String(raw))
    } catch (unreadable: Exception) {
        throw ApiError(200, R.string.error_failed, null)
    }

    fun get(path: String): JSONObject = json(bytes(path, null))

    fun post(path: String, body: JSONObject): ByteArray = bytes(path, body.toString().toByteArray())

    fun postJson(path: String, body: JSONObject): JSONObject = json(post(path, body))

    fun hear(recording: ByteArray, milliseconds: Long): String =
        json(bytes("hear?durationMs=$milliseconds", recording, "audio/mp4")).optString("text")

    /** Polar's answer, sentence by sentence as it is written. */
    fun talk(turns: List<Pair<String, String>>, sentence: (String) -> Unit) {
        val array = JSONArray()
        for ((role, text) in turns) array.put(JSONObject().put("role", role).put("text", text))
        call("talk", JSONObject().put("turns", array).toString().toByteArray(), "application/json") { connection ->
            val splitter = Sentences()
            val buffer = CharArray(256)
            connection.inputStream.reader(Charsets.UTF_8).use { reader ->
                while (true) {
                    val count = reader.read(buffer)
                    if (count < 0) break
                    splitter.add(String(buffer, 0, count)).forEach(sentence)
                }
            }
            splitter.rest()?.let(sentence)
        }
    }
}
