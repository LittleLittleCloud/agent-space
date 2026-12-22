using System.IO.Compression;
using System.Text;

namespace AgentSpace.Msc.Tests;

/// <summary>The parts of msc desktop that don't need a display: key names, keysyms and the PNG writer.</summary>
public class DesktopTests
{
    [Theory]
    [InlineData("enter", "Return")]
    [InlineData("ESC", "Escape")]
    [InlineData("pagedown", "Next")]
    [InlineData("page_up", "Prior")]
    [InlineData("cmd", "Super_L")]
    [InlineData("option", "Alt_L")]
    [InlineData("backspace", "BackSpace")]
    [InlineData("arrowleft", "Left")]
    public void NamesAgentsUseMapToXKeysyms(string name, string keysym) => Assert.Equal(keysym, X11Desktop.KeyNames[name]);

    [Theory]
    [InlineData('a', 0x61)]
    [InlineData('~', 0x7e)]
    [InlineData('é', 0xe9)]
    [InlineData('\n', 0xff0d)]
    [InlineData('\t', 0xff09)]
    [InlineData('你', 0x01004f60)]
    public void CharactersMapToKeysyms(char c, int keysym) => Assert.Equal((nuint)keysym, X11Desktop.CharKeysym(c));

    [Fact]
    public void EmojiUseTheirCodePoint() => Assert.Equal((nuint)(0x01000000 + 0x1F600), X11Desktop.CharKeysym(char.ConvertToUtf32("😀", 0)));

    [Fact]
    public void WritesAPngThatDecodesToTheSamePixels()
    {
        const int width = 37, height = 11;
        var rgb = new byte[width * height * 3];
        new Random(7).NextBytes(rgb);
        // A flat band, so Sub and Up rows are both used.
        for (var i = 0; i < width * 3 * 4; i++) rgb[i] = 200;
        var png = Png.Encode(rgb, width, height);

        Assert.Equal([0x89, (byte)'P', (byte)'N', (byte)'G', 0x0d, 0x0a, 0x1a, 0x0a], png[..8]);
        var chunks = new Dictionary<string, byte[]>();
        for (var at = 8; at < png.Length;)
        {
            var length = System.Buffers.Binary.BinaryPrimitives.ReadInt32BigEndian(png.AsSpan(at));
            var type = Encoding.ASCII.GetString(png, at + 4, 4);
            chunks[type] = png[(at + 8)..(at + 8 + length)];
            at += 12 + length;
        }
        Assert.Equal(width, System.Buffers.Binary.BinaryPrimitives.ReadInt32BigEndian(chunks["IHDR"]));
        Assert.Contains("IEND", chunks.Keys);

        using var z = new ZLibStream(new MemoryStream(chunks["IDAT"]), CompressionMode.Decompress);
        using var raw = new MemoryStream();
        z.CopyTo(raw);
        var data = raw.ToArray();
        var stride = width * 3;
        var decoded = new byte[rgb.Length];
        for (var y = 0; y < height; y++)
        {
            var filter = data[y * (stride + 1)];
            for (var i = 0; i < stride; i++)
            {
                var v = data[y * (stride + 1) + 1 + i];
                var left = i >= 3 ? decoded[y * stride + i - 3] : 0;
                var above = y > 0 ? decoded[(y - 1) * stride + i] : 0;
                decoded[y * stride + i] = filter switch { 0 => v, 1 => (byte)(v + left), 2 => (byte)(v + above), _ => throw new InvalidDataException($"filter {filter}") };
            }
        }
        Assert.Equal(rgb, decoded);
    }
}
