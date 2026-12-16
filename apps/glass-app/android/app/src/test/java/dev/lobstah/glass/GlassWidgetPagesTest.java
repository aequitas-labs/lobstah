package dev.lobstah.glass;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import android.widget.AdapterView;
import java.util.ArrayList;
import java.util.List;
import org.junit.Test;

public class GlassWidgetPagesTest {
    private GlassWidgetFeed.Attention decisions(String... routes) {
        List<GlassWidgetFeed.Item> items = new ArrayList<>();
        for (String route : routes) items.add(new GlassWidgetFeed.Item("decision", "Title", "Detail", null, route));
        return new GlassWidgetFeed.Attention(true, routes.length, items, "https://glass.lobstah.dev/");
    }

    @Test
    public void preservesThePageWhileTheSameDecisionsRefresh() {
        GlassWidgetFeed.Attention previous = decisions("#card/c1", "#card/c2", "#card/c3");
        GlassWidgetFeed.Attention refreshed = decisions("#card/c1", "#card/c2", "#card/c3");
        assertTrue(previous.hasSameDecisions(refreshed));
        assertTrue(previous.hasSameDecisions(new GlassWidgetFeed.Attention(true, 15, refreshed.items, refreshed.glassOrigin)));
    }

    @Test
    public void resetsThePageWhenAnswersRemoveDecisions() {
        GlassWidgetFeed.Attention previous = decisions("#card/c1", "#card/c2", "#card/c3");
        assertFalse(previous.hasSameDecisions(decisions("#card/c1", "#card/c3")));
        assertFalse(previous.hasSameDecisions(decisions("#card/c1")));
        assertFalse(previous.hasSameDecisions(decisions()));
    }

    @Test
    public void resetsThePageWhenTheOrderOrConnectionChanges() {
        GlassWidgetFeed.Attention previous = decisions("#card/c1", "#card/c2");
        assertFalse(previous.hasSameDecisions(decisions("#card/c2", "#card/c1")));
        assertFalse(decisions().hasSameDecisions(GlassWidgetFeed.Attention.signedOut()));
    }
    @Test
    public void ignoresStaleRowsAfterTheDecisionListShrinks() {
        GlassWidgetFeed.Attention remaining = decisions("#card/c7");
        assertEquals(7L, remaining.decisionIdAt(0));
        assertEquals(AdapterView.INVALID_ROW_ID, remaining.decisionIdAt(1));
        assertEquals(AdapterView.INVALID_ROW_ID, remaining.decisionIdAt(2));
        assertEquals(AdapterView.INVALID_ROW_ID, remaining.decisionIdAt(-1));
        assertEquals(AdapterView.INVALID_ROW_ID, decisions().decisionIdAt(0));
    }

}
