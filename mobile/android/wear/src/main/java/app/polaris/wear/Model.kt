package app.polaris.wear

import java.net.URI
import org.json.JSONArray
import org.json.JSONObject

/** What `/api/v1/watch` answers, and the few decisions the watch makes on it (the Apple one: PolarisWatch/Model.swift). */
data class Agent(val id: String, val title: String, val project: String, val state: String, val at: String)

data class Project(val id: String, val name: String)

data class Home(val waiting: Int, val agents: List<Agent>, val projects: List<Project>)

data class Question(val requestId: String, val kind: String, val text: String, val options: List<String>)

data class Detail(
    val title: String,
    val doing: String,
    val answer: String,
    val question: Question?,
    val canReply: Boolean,
    val canStop: Boolean
)

data class Window(val kind: String, val label: String?, val used: Double?)

data class Account(val name: String, val windows: List<Window>)

private fun JSONArray?.objects(): List<JSONObject> =
    if (this == null) emptyList() else (0 until length()).mapNotNull { optJSONObject(it) }

private fun JSONObject.text(key: String): String = if (isNull(key)) "" else optString(key)

fun readHome(json: JSONObject) = Home(
    json.optInt("waiting"),
    json.optJSONArray("agents").objects().map {
        Agent(it.text("id"), it.text("title"), it.text("project"), it.text("state"), it.text("at"))
    },
    json.optJSONArray("projects").objects().map { Project(it.text("id"), it.text("name")) }
)

fun readDetail(json: JSONObject): Detail {
    val question = json.optJSONObject("question")?.let { asked ->
        val options = asked.optJSONArray("options")
        Question(
            asked.text("requestId"),
            asked.text("kind"),
            asked.text("text"),
            if (options == null) emptyList() else (0 until options.length()).map { options.optString(it) }
        )
    }
    return Detail(
        json.text("title"),
        json.text("doing"),
        json.text("answer"),
        question,
        json.optBoolean("canReply"),
        json.optBoolean("canStop")
    )
}

fun readUsage(json: JSONObject): List<Account> = json.optJSONArray("accounts").objects().map { account ->
    Account(
        account.text("name"),
        account.optJSONArray("windows").objects().map {
            Window(it.text("kind"), it.text("label").ifEmpty { null }, if (it.isNull("used")) null else it.optDouble("used"))
        }
    )
}

/** What is left of a plan window, 0 to 100; null when the provider named no figure. */
fun percentLeft(used: Double?): Int? = used?.let { Math.round(100 - it.coerceIn(0.0, 100.0)).toInt() }

/** The address somebody said or typed, as an origin to call. Plain http only for a server on this network. */
fun serverOrigin(raw: String): String? {
    var text = raw.trim().lowercase().replace(" ", "")
    if (text.isEmpty()) return null
    if (!text.contains("://")) text = "https://$text"
    val url = try {
        URI(text)
    } catch (invalid: Exception) {
        return null
    }
    val host = url.host ?: return null
    if (url.userInfo != null || (url.scheme != "https" && url.scheme != "http")) return null
    if (url.scheme == "http" && !isLocalHost(host)) return null
    return "${url.scheme}://$host" + if (url.port > 0) ":${url.port}" else ""
}

fun isLocalHost(host: String): Boolean {
    if (host == "localhost" || host.endsWith(".local") || host.endsWith(".lan") || !host.contains(".")) return true
    val labels = host.split(".")
    val parts = labels.mapNotNull { it.toIntOrNull() }
    if (labels.size != 4 || parts.size != 4) return false
    return parts[0] == 10 || parts[0] == 127 || (parts[0] == 192 && parts[1] == 168) ||
        (parts[0] == 172 && parts[1] in 16..31)
}

/** Takes whole sentences off the front of an answer still being written, so each is said as soon as it ends. */
class Sentences {
    private var pending = ""

    fun add(chunk: String): List<String> {
        pending += chunk
        val out = mutableListOf<String>()
        while (true) {
            val end = boundary(pending) ?: return out
            val sentence = pending.substring(0, end).trim()
            if (sentence.isNotEmpty()) out.add(sentence)
            pending = pending.substring(end)
        }
    }

    fun rest(): String? {
        val last = pending.trim()
        pending = ""
        return last.ifEmpty { null }
    }

    private fun boundary(text: String): Int? {
        for (index in text.indices) {
            if (text[index] == '\n') return index + 1
            if (text[index] in ".!?" && index + 1 < text.length && text[index + 1].isWhitespace()) return index + 1
        }
        return null
    }
}

/** The sentence for a refusal, by the server's `error` code. */
fun errorText(status: Int, code: String?): Int = when (code) {
    "signed_out" -> R.string.error_signed_out
    "not_allowed" -> R.string.error_not_allowed
    "slow_down" -> R.string.error_slow_down
    "gone" -> R.string.error_gone
    "answered" -> R.string.error_answered
    "expired" -> R.string.error_expired
    "ended" -> R.string.error_ended
    "no_project" -> R.string.error_no_project
    "usage_limit" -> R.string.error_usage_limit
    "no_model", "no_voice_provider" -> R.string.error_no_voice
    else -> if (status == 401) R.string.error_signed_out else R.string.error_failed
}
