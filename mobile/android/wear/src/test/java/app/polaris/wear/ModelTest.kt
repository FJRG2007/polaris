package app.polaris.wear

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ModelTest {
    @Test
    fun addressBecomesAnOrigin() {
        assertEquals("https://polaris.example.com", serverOrigin(" Polaris.Example.com/polar "))
        assertEquals("http://192.168.1.5:3000", serverOrigin("http://192.168.1.5:3000"))
        assertNull(serverOrigin("http://polaris.example.com"))
        assertNull(serverOrigin("https://user@polaris.example.com"))
        assertNull(serverOrigin(""))
    }

    @Test
    fun sentencesAreSaidAsTheyEnd() {
        val sentences = Sentences()
        assertEquals(emptyList<String>(), sentences.add("It is 3.14 "))
        assertEquals(listOf("It is 3.14 now."), sentences.add("now. And"))
        assertEquals(listOf("And more"), sentences.add(" more\nlast"))
        assertEquals("last", sentences.rest())
        assertNull(sentences.rest())
    }

    @Test
    fun aQuestionIsRead() {
        val detail = readDetail(
            JSONObject("""{"title":"T","question":{"requestId":"r","kind":"question","text":"Which?","options":["a","b"]},"canReply":true}""")
        )
        assertEquals(listOf("a", "b"), detail.question?.options)
        assertEquals("", detail.answer)
    }

    @Test
    fun figures() {
        assertEquals(70, percentLeft(30.4))
        assertEquals(0, percentLeft(140.0))
        assertNull(percentLeft(null))
    }
}
