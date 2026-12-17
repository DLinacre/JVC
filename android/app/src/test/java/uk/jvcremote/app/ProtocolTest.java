package uk.jvcremote.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.json.JSONObject;
import org.junit.Test;

public class ProtocolTest {
  @Test public void smartCenterBodyMatchesBridge() {
    assertEquals("<?xml version=\"1.0\" ?><remote><key code=\"1012\"/></remote>", VestelTv.keyXml(1012));
  }
  @Test public void methodOrderInAutoMode() {
    VestelTv tv = new VestelTv("192.168.1.20", 56789, null, "auto", "", 1000);
    assertEquals("http://192.168.1.20:56789/apps/", tv.appUrl);
    assertEquals("[smartcenter, vr, tcp4660]", tv.candidateMethods().toString());
    tv.workingMethod = "vr";
    assertEquals("[vr, smartcenter, tcp4660]", tv.candidateMethods().toString());
  }
  @Test public void ssdpHeaderParsingIsCaseInsensitive() {
    String r = "HTTP/1.1 200 OK\r\nLOCATION: http://192.168.1.20:56790/dd.xml\r\nst: urn:dial-multiscreen-org:service:dial:1\r\n\r\n";
    assertEquals("http://192.168.1.20:56790/dd.xml", Ssdp.header(r, "location"));
    assertEquals(Ssdp.DIAL_ST, Ssdp.header(r, "ST"));
  }
  @Test public void vestelBrandDetection() throws Exception {
    assertTrue(Api.isVestelLike(new JSONObject("{\"manufacturer\":\"VESTEL\",\"friendlyName\":\"Living room\",\"modelName\":\"MB181\"}")));
    assertTrue(Api.isVestelLike(new JSONObject("{\"manufacturer\":\"Bush\",\"friendlyName\":\"TV\",\"modelName\":\"DLED32\"}")));
    assertFalse(Api.isVestelLike(new JSONObject("{\"manufacturer\":\"Samsung\",\"friendlyName\":\"[TV] Samsung\",\"modelName\":\"UE43\"}")));
  }
}
