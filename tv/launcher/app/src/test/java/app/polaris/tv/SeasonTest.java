package app.polaris.tv;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

import java.time.LocalDate;

/** The dates are dashboard/packages/core/src/seasons.ts's: a TV and a browser of one Polaris dress up together. */
public class SeasonTest {

    private static String on(String day) {
        return Season.on(LocalDate.parse(day), "");
    }

    @Test
    public void eachSeasonKeepsBothItsEnds() {
        assertEquals("", on("2026-10-06"));
        assertEquals(Festival.HALLOWEEN, on("2026-10-07"));
        assertEquals(Festival.HALLOWEEN, on("2026-11-02"));
        assertEquals("", on("2026-11-03"));
        assertEquals("", on("2026-11-14"));
        assertEquals(Festival.CHRISTMAS, on("2026-11-15"));
        assertEquals(Festival.CHRISTMAS, on("2026-12-30"));
        assertEquals(Festival.NEW_YEAR, on("2026-12-31"));
        assertEquals(Festival.NEW_YEAR, on("2027-01-01"));
        assertEquals(Festival.CHRISTMAS, on("2027-01-02"));
        assertEquals(Festival.CHRISTMAS, on("2027-01-09"));
        assertEquals("", on("2027-01-10"));
    }

    @Test
    public void theLunarNewYearLastsFifteenDays() {
        // 17 February 2026 and 6 February 2027 are the first days of their lunar years.
        assertEquals("", on("2026-02-16"));
        assertEquals(Festival.LUNAR_NEW_YEAR, on("2026-02-17"));
        assertEquals(Festival.LUNAR_NEW_YEAR, on("2026-03-03"));
        assertEquals("", on("2026-03-04"));
        assertEquals(Festival.LUNAR_NEW_YEAR, on("2027-02-06"));
    }

    @Test
    public void thePolarisCalendarDecides() {
        LocalDate october = LocalDate.parse("2026-10-20");
        assertEquals("", Season.on(october, Season.OFF));
        assertEquals("", Season.on(october, "{\"halloween\":{\"enabled\":false}}"));
        String moved = "{\"halloween\":{\"enabled\":true,\"window\":{\"from\":{\"month\":10,\"day\":25},\"to\":{\"month\":10,\"day\":31}}}}";
        assertEquals("", Season.on(october, moved));
        assertEquals(Festival.HALLOWEEN, Season.on(LocalDate.parse("2026-10-31"), moved));
    }

    @Test
    public void aCalendarThatDoesNotReadLeavesTheUsualDates() {
        LocalDate day = LocalDate.parse("2026-12-10");
        assertEquals(Festival.CHRISTMAS, Season.on(day, "not json"));
        assertEquals(Festival.CHRISTMAS, Season.on(day, "{\"winter\":{\"window\":{\"from\":{\"month\":13,\"day\":1}}}}"));
        assertEquals(Festival.CHRISTMAS, Season.on(day, null));
    }

    @Test
    public void winterGreetsOnlyAroundChristmas() {
        assertFalse(Season.greets(Festival.CHRISTMAS, LocalDate.parse("2026-11-20")));
        assertTrue(Season.greets(Festival.CHRISTMAS, LocalDate.parse("2026-12-24")));
        assertTrue(Season.greets(Festival.CHRISTMAS, LocalDate.parse("2027-01-06")));
        assertTrue(Season.greets(Festival.HALLOWEEN, LocalDate.parse("2026-10-07")));
    }

    @Test
    public void aSeasonIsAFestivalWithNoEnd() {
        Festival winter = Festival.seasonal(Festival.CHRISTMAS);
        assertTrue(winter.active(LocalDate.parse("2030-01-01")));
        assertEquals(Festival.FROST, winter.accentColor());
        assertFalse(Festival.seasonal("").active(LocalDate.parse("2030-01-01")));
    }
}
